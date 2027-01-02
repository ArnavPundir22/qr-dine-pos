import Redis from "ioredis";
import type {
  IntentIndexRecord,
  OneTimeResetRecord,
  SSEEventPayload,
  StoreAdapter,
  TelegramCallbackRecord,
  TokenFamilyRecord,
} from "./store";

const PUBSUB_CHANNEL = "qrdine:sse:events";

export class RedisStore implements StoreAdapter {
  readonly mode = "redis" as const;

  private client: Redis;
  private sub: Redis;
  private inflight = new Map<string, Promise<unknown>>();
  private locks = new Map<string, Promise<void>>();
  private subscribers = new Set<(payload: SSEEventPayload) => void>();

  constructor(redisUrl: string) {
    this.client = new Redis(redisUrl, { maxRetriesPerRequest: 3, lazyConnect: true });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3, lazyConnect: true });

    this.client.on("error", () => {});
    this.sub.on("error", () => {});
    this.sub.on("ready", () => {
      void this.sub.subscribe(PUBSUB_CHANNEL).catch(() => {});
    });

    this.sub.on("message", (channel, message) => {
      if (channel !== PUBSUB_CHANNEL) return;
      try {
        const parsed = JSON.parse(message) as SSEEventPayload;
        for (const fn of this.subscribers) fn(parsed);
      } catch {
        // Ignore malformed event payloads
      }
    });

    void this.sub.subscribe(PUBSUB_CHANNEL).catch(() => {});
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson<T>(key: string, value: T, ttlSec: number): Promise<void> {
    await this.client.set(key, JSON.stringify(value), "EX", Math.max(1, ttlSec));
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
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
    return this.getJson<T>(`idem:${key}`);
  }

  async setIdempotent<T>(key: string, value: T, ttlSec = 900): Promise<void> {
    await this.setJson(`idem:${key}`, value, ttlSec);
  }

  async checkAndSetCooldown(
    key: string,
    cooldownSec: number,
  ): Promise<{ allowed: boolean; remainingSec: number }> {
    const fullKey = `cd:${key}`;
    const ok = await this.client.set(fullKey, "1", "EX", Math.max(1, cooldownSec), "NX");
    if (ok === "OK") return { allowed: true, remainingSec: 0 };
    const ttl = await this.client.ttl(fullKey);
    return { allowed: false, remainingSec: Math.max(1, ttl) };
  }

  async incrementRateLimit(
    key: string,
    windowSec: number,
    max: number,
  ): Promise<{ allowed: boolean; count: number; retryAfterSec: number }> {
    const fullKey = `rl:${key}`;
    const lua = `
      local c = redis.call("INCR", KEYS[1])
      local t = redis.call("TTL", KEYS[1])
      if c == 1 or t < 0 then
        redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
        t = tonumber(ARGV[1])
      end
      return { c, t }
    `;
    const [countRaw, ttlRaw] = (await this.client.eval(
      lua,
      1,
      fullKey,
      String(Math.max(1, windowSec)),
    )) as [number, number];
    const count = Number(countRaw);
    const ttl = Number(ttlRaw);
    return {
      allowed: count <= max,
      count,
      retryAfterSec: Math.max(1, ttl),
    };
  }

  async saveTokenFamily(record: TokenFamilyRecord): Promise<void> {
    const ttlSec = Math.max(60, Math.ceil((record.expiresAt - Date.now()) / 1000));
    await this.setJson(`tf:${record.familyId}`, record, ttlSec);
  }

  async rotateToken(
    familyId: string,
    presentedGeneration: number,
  ): Promise<
    | { ok: true; record: TokenFamilyRecord }
    | { ok: false; reason: "not_found" | "revoked" | "reused" | "expired" }
  > {
    const key = `tf:${familyId}`;
    // Atomic Lua rotation prevents multi-pod race conditions
    const lua = `
      local raw = redis.call("GET", KEYS[1])
      if not raw then return "NOT_FOUND" end
      local rec = cjson.decode(raw)
      if rec.revoked then return "REVOKED" end
      local now = tonumber(ARGV[1])
      local gen = tonumber(ARGV[2])
      if now > rec.expiresAt then
        redis.call("DEL", KEYS[1])
        return "EXPIRED"
      end
      if gen ~= rec.generation then
        rec.revoked = true
        redis.call("SET", KEYS[1], cjson.encode(rec), "KEEPTTL")
        return "REUSED"
      end
      rec.generation = rec.generation + 1
      local updated = cjson.encode(rec)
      redis.call("SET", KEYS[1], updated, "KEEPTTL")
      return updated
    `;
    const res = (await this.client.eval(
      lua,
      1,
      key,
      String(Date.now()),
      String(presentedGeneration),
    )) as string;

    if (res === "NOT_FOUND") return { ok: false, reason: "not_found" };
    if (res === "REVOKED") return { ok: false, reason: "revoked" };
    if (res === "EXPIRED") return { ok: false, reason: "expired" };
    if (res === "REUSED") return { ok: false, reason: "reused" };
    return { ok: true, record: JSON.parse(res) as TokenFamilyRecord };
  }

  async revokeTokenFamily(familyId: string): Promise<void> {
    const rec = await this.getJson<TokenFamilyRecord>(`tf:${familyId}`);
    if (rec) {
      rec.revoked = true;
      await this.saveTokenFamily(rec);
    }
  }

  private runLocalMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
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

  async withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    return this.runLocalMutex(key, async () => {
      const fullKey = `lock:${key}`;
      const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
      const leaseMs = Math.max(500, ttlMs);
      const deadline = Date.now() + Math.max(leaseMs, 4000);
      let acquired = false;

      while (!acquired) {
        const ok = await this.client.set(fullKey, token, "PX", leaseMs, "NX");
        if (ok === "OK") {
          acquired = true;
          break;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for Redis lock "${key}"`);
        }
        await new Promise((r) => setTimeout(r, 15 + Math.floor(Math.random() * 25)));
      }

      try {
        return await fn();
      } finally {
        const releaseLua = `
          if redis.call("GET", KEYS[1]) == ARGV[1] then
            return redis.call("DEL", KEYS[1])
          end
          return 0
        `;
        await this.client.eval(releaseLua, 1, fullKey, token).catch(() => {});
      }
    });
  }

  async saveResetToken(token: string, record: OneTimeResetRecord): Promise<void> {
    const ttlSec = Math.max(30, Math.ceil((record.expiresAt - Date.now()) / 1000));
    await this.setJson(`rst:${token}`, record, ttlSec);
  }

  async consumeResetToken(
    token: string,
    expectedSlug?: string,
  ): Promise<OneTimeResetRecord | null> {
    const key = `rst:${token}`;
    const lua = `
      local raw = redis.call("GET", KEYS[1])
      if not raw then return nil end
      local rec = cjson.decode(raw)
      local now = tonumber(ARGV[1])
      local expectedSlug = ARGV[2]
      if expectedSlug ~= "" and rec.slug ~= expectedSlug then
        return nil
      end
      redis.call("DEL", KEYS[1])
      if now > rec.expiresAt then
        return nil
      end
      return raw
    `;
    const raw = (await this.client.eval(
      lua,
      1,
      key,
      String(Date.now()),
      expectedSlug ?? "",
    )) as string | null;
    if (!raw) return null;
    try {
      return JSON.parse(raw) as OneTimeResetRecord;
    } catch {
      return null;
    }
  }

  async seedFeedbackOrders(slug: string, orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    await this.client.sadd(`fb:${slug}`, ...orderIds);
  }

  async hasFeedback(slug: string, orderId: string): Promise<boolean> {
    const res = await this.client.sismember(`fb:${slug}`, orderId);
    return res === 1;
  }

  async markFeedback(slug: string, orderId: string): Promise<void> {
    await this.client.sadd(`fb:${slug}`, orderId);
  }

  async setIntentIndex(intentId: string, record: IntentIndexRecord): Promise<void> {
    await this.setJson(`intent:${intentId}`, record, 86400);
  }

  async getIntentIndex(intentId: string): Promise<IntentIndexRecord | null> {
    return this.getJson<IntentIndexRecord>(`intent:${intentId}`);
  }

  async setTelegramCallback(token: string, record: TelegramCallbackRecord): Promise<void> {
    await this.setJson(`tg_cb:${token}`, record, 86400);
  }

  async getTelegramCallback(token: string): Promise<TelegramCallbackRecord | null> {
    return this.getJson<TelegramCallbackRecord>(`tg_cb:${token}`);
  }

  async pushDlqJob(key: string, serializedJob: string): Promise<void> {
    await this.client.rpush(`dlq:${key}`, serializedJob);
  }

  async listDlqJobs(key: string): Promise<string[]> {
    return this.client.lrange(`dlq:${key}`, 0, -1);
  }

  async listAllDlqEntries(): Promise<{ key: string; jobs: string[] }[]> {
    const entries: { key: string; jobs: string[] }[] = [];
    let cursor = "0";
    do {
      const [nextCursor, keys] = await this.client.scan(cursor, "MATCH", "dlq:*", "COUNT", 100);
      cursor = nextCursor;
      for (const fullKey of keys) {
        const jobs = await this.client.lrange(fullKey, 0, -1);
        if (jobs.length > 0) {
          entries.push({ key: fullKey.slice(4), jobs });
        }
      }
    } while (cursor !== "0");
    return entries;
  }

  async replaceDlqJobs(key: string, serializedJobs: string[]): Promise<void> {
    const fullKey = `dlq:${key}`;
    const pipeline = this.client.multi();
    pipeline.del(fullKey);
    if (serializedJobs.length > 0) {
      pipeline.rpush(fullKey, ...serializedJobs);
    }
    await pipeline.exec();
  }

  async publishEvent(payload: SSEEventPayload): Promise<void> {
    await this.client.publish(PUBSUB_CHANNEL, JSON.stringify(payload));
  }

  subscribeEvents(handler: (payload: SSEEventPayload) => void): () => void {
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.client.ping();
      return pong === "PONG";
    } catch {
      return false;
    }
  }
}
