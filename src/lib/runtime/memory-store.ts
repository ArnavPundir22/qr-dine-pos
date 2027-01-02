import type {
  IntentIndexRecord,
  OneTimeResetRecord,
  SSEEventPayload,
  StoreAdapter,
  TelegramCallbackRecord,
  TokenFamilyRecord,
} from "./store";

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export class MemoryStore implements StoreAdapter {
  readonly mode = "memory" as const;

  private kv = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private idempotency = new Map<string, CacheEntry<unknown>>();
  private cooldowns = new Map<string, number>();
  private rateLimits = new Map<string, RateBucket>();
  private families = new Map<string, TokenFamilyRecord>();
  private resetTokens = new Map<string, OneTimeResetRecord>();
  private feedbackSets = new Map<string, Set<string>>();
  private intentIndex = new Map<string, CacheEntry<IntentIndexRecord>>();
  private tgCallbacks = new Map<string, CacheEntry<TelegramCallbackRecord>>();
  private dlqLists = new Map<string, string[]>();
  private locks = new Map<string, Promise<void>>();
  private subscribers = new Set<(payload: SSEEventPayload) => void>();
  private writeOps = 0;

  private pruneExpired(): void {
    this.writeOps += 1;
    if (
      this.writeOps % 50 !== 0 &&
      this.rateLimits.size < 500 &&
      this.idempotency.size < 500
    ) {
      return;
    }
    const now = Date.now();
    for (const [k, v] of this.kv) if (now > v.expiresAt) this.kv.delete(k);
    for (const [k, v] of this.idempotency) if (now > v.expiresAt) this.idempotency.delete(k);
    for (const [k, until] of this.cooldowns) if (now >= until) this.cooldowns.delete(k);
    for (const [k, b] of this.rateLimits) if (now >= b.resetAt) this.rateLimits.delete(k);
    for (const [k, f] of this.families) if (now > f.expiresAt) this.families.delete(k);
    for (const [k, r] of this.resetTokens) if (now > r.expiresAt) this.resetTokens.delete(k);
    for (const [k, v] of this.intentIndex) if (now > v.expiresAt) this.intentIndex.delete(k);
    for (const [k, v] of this.tgCallbacks) if (now > v.expiresAt) this.tgCallbacks.delete(k);
  }

  async getJson<T>(key: string): Promise<T | null> {
    const entry = this.kv.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.kv.delete(key);
      return null;
    }
    return entry.value as T;
  }

  async setJson<T>(key: string, value: T, ttlSec: number): Promise<void> {
    this.pruneExpired();
    this.kv.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  }

  async del(key: string): Promise<void> {
    this.kv.delete(key);
  }

  async singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = fn().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  async getIdempotent<T>(key: string): Promise<T | null> {
    const entry = this.idempotency.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.idempotency.delete(key);
      return null;
    }
    return entry.value as T;
  }

  async setIdempotent<T>(key: string, value: T, ttlSec = 900): Promise<void> {
    this.pruneExpired();
    this.idempotency.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  }

  async checkAndSetCooldown(
    key: string,
    cooldownSec: number,
  ): Promise<{ allowed: boolean; remainingSec: number }> {
    const now = Date.now();
    const until = this.cooldowns.get(key);
    if (until && now < until) {
      return { allowed: false, remainingSec: Math.ceil((until - now) / 1000) };
    }
    this.cooldowns.set(key, now + cooldownSec * 1000);
    return { allowed: true, remainingSec: 0 };
  }

  async incrementRateLimit(
    key: string,
    windowSec: number,
    max: number,
  ): Promise<{ allowed: boolean; count: number; retryAfterSec: number }> {
    const now = Date.now();
    let bucket = this.rateLimits.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowSec * 1000 };
    }
    this.pruneExpired();
    bucket.count += 1;
    this.rateLimits.set(key, bucket);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return {
      allowed: bucket.count <= max,
      count: bucket.count,
      retryAfterSec,
    };
  }

  async saveTokenFamily(record: TokenFamilyRecord): Promise<void> {
    this.families.set(record.familyId, { ...record });
  }

  async rotateToken(
    familyId: string,
    presentedGeneration: number,
  ): Promise<
    | { ok: true; record: TokenFamilyRecord }
    | { ok: false; reason: "not_found" | "revoked" | "reused" | "expired" }
  > {
    const record = this.families.get(familyId);
    if (!record) return { ok: false, reason: "not_found" };
    if (record.revoked) return { ok: false, reason: "revoked" };
    if (Date.now() > record.expiresAt) {
      this.families.delete(familyId);
      return { ok: false, reason: "expired" };
    }
    if (presentedGeneration !== record.generation) {
      record.revoked = true;
      this.families.set(familyId, record);
      return { ok: false, reason: "reused" };
    }
    const updated: TokenFamilyRecord = { ...record, generation: record.generation + 1 };
    this.families.set(familyId, updated);
    return { ok: true, record: updated };
  }

  async revokeTokenFamily(familyId: string): Promise<void> {
    const existing = this.families.get(familyId);
    if (existing) {
      existing.revoked = true;
      this.families.set(familyId, existing);
    }
  }

  async withLock<T>(key: string, _ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  async saveResetToken(token: string, record: OneTimeResetRecord): Promise<void> {
    this.resetTokens.set(token, record);
  }

  async consumeResetToken(
    token: string,
    expectedSlug?: string,
  ): Promise<OneTimeResetRecord | null> {
    const record = this.resetTokens.get(token);
    if (!record) return null;
    if (expectedSlug && record.slug !== expectedSlug) {
      // Preserve untouched tokens when a mismatched slug submits them
      return null;
    }
    this.resetTokens.delete(token);
    if (Date.now() > record.expiresAt) return null;
    return record;
  }

  async seedFeedbackOrders(slug: string, orderIds: string[]): Promise<void> {
    let set = this.feedbackSets.get(slug);
    if (!set) {
      set = new Set<string>();
      this.feedbackSets.set(slug, set);
    }
    for (const id of orderIds) set.add(id);
  }

  async hasFeedback(slug: string, orderId: string): Promise<boolean> {
    return this.feedbackSets.get(slug)?.has(orderId) ?? false;
  }

  async markFeedback(slug: string, orderId: string): Promise<void> {
    await this.seedFeedbackOrders(slug, [orderId]);
  }

  async setIntentIndex(intentId: string, record: IntentIndexRecord): Promise<void> {
    this.intentIndex.set(intentId, { value: record, expiresAt: Date.now() + 86400 * 1000 });
  }

  async getIntentIndex(intentId: string): Promise<IntentIndexRecord | null> {
    const entry = this.intentIndex.get(intentId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.intentIndex.delete(intentId);
      return null;
    }
    return entry.value;
  }

  async setTelegramCallback(token: string, record: TelegramCallbackRecord): Promise<void> {
    this.tgCallbacks.set(token, { value: record, expiresAt: Date.now() + 86400 * 1000 });
  }

  async getTelegramCallback(token: string): Promise<TelegramCallbackRecord | null> {
    const entry = this.tgCallbacks.get(token);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.tgCallbacks.delete(token);
      return null;
    }
    return entry.value;
  }

  async pushDlqJob(key: string, serializedJob: string): Promise<void> {
    const list = this.dlqLists.get(key) ?? [];
    list.push(serializedJob);
    this.dlqLists.set(key, list);
  }

  async listDlqJobs(key: string): Promise<string[]> {
    return [...(this.dlqLists.get(key) ?? [])];
  }

  async listAllDlqEntries(): Promise<{ key: string; jobs: string[] }[]> {
    const entries: { key: string; jobs: string[] }[] = [];
    for (const [key, jobs] of this.dlqLists.entries()) {
      if (jobs.length > 0) entries.push({ key, jobs: [...jobs] });
    }
    return entries;
  }

  async replaceDlqJobs(key: string, serializedJobs: string[]): Promise<void> {
    if (serializedJobs.length === 0) {
      this.dlqLists.delete(key);
      return;
    }
    this.dlqLists.set(key, [...serializedJobs]);
  }

  async publishEvent(payload: SSEEventPayload): Promise<void> {
    for (const fn of this.subscribers) {
      try {
        fn(payload);
      } catch {
        // Isolate subscriber callback errors
      }
    }
  }

  subscribeEvents(handler: (payload: SSEEventPayload) => void): () => void {
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }

  async ping(): Promise<boolean> {
    return true;
  }
}
