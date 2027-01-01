import type { StaffRole } from "@/lib/domain/schemas";

export interface TokenFamilyRecord {
  familyId: string;
  slug: string;
  role: StaffRole;
  generation: number;
  revoked: boolean;
  expiresAt: number;
}

export interface OneTimeResetRecord {
  slug: string;
  role: StaffRole;
  expiresAt: number;
}

export interface IntentIndexRecord {
  slug: string;
  orderId: string;
}

export interface TelegramCallbackRecord {
  slug: string;
  action: "ack" | "prep" | "ready" | "resolve" | "serve" | "pay_cash" | "pay_card" | "pay_upi";
  targetId: string;
}

export interface SSEEventPayload {
  channel: string; // e.g. `staff:${slug}` | `print:${slug}` | `order:${slug}:${orderId}`
  event: string;
  data: unknown;
}

export interface StoreAdapter {
  readonly mode: "memory" | "redis";

  getJson<T>(key: string): Promise<T | null>;
  setJson<T>(key: string, value: T, ttlSec: number): Promise<void>;
  del(key: string): Promise<void>;

  singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T>;

  getIdempotent<T>(key: string): Promise<T | null>;
  setIdempotent<T>(key: string, value: T, ttlSec?: number): Promise<void>;

  checkAndSetCooldown(
    key: string,
    cooldownSec: number,
  ): Promise<{ allowed: boolean; remainingSec: number }>;

  incrementRateLimit(
    key: string,
    windowSec: number,
    max: number,
  ): Promise<{ allowed: boolean; count: number; retryAfterSec: number }>;

  saveTokenFamily(record: TokenFamilyRecord): Promise<void>;
  rotateToken(
    familyId: string,
    presentedGeneration: number,
  ): Promise<{ ok: true; record: TokenFamilyRecord } | { ok: false; reason: "not_found" | "revoked" | "reused" | "expired" }>;
  revokeTokenFamily(familyId: string): Promise<void>;

  saveResetToken(token: string, record: OneTimeResetRecord): Promise<void>;
  consumeResetToken(token: string, expectedSlug?: string): Promise<OneTimeResetRecord | null>;

  withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T>;

  seedFeedbackOrders(slug: string, orderIds: string[]): Promise<void>;
  hasFeedback(slug: string, orderId: string): Promise<boolean>;
  markFeedback(slug: string, orderId: string): Promise<void>;

  setIntentIndex(intentId: string, record: IntentIndexRecord): Promise<void>;
  getIntentIndex(intentId: string): Promise<IntentIndexRecord | null>;

  setTelegramCallback(token: string, record: TelegramCallbackRecord): Promise<void>;
  getTelegramCallback(token: string): Promise<TelegramCallbackRecord | null>;

  pushDlqJob(key: string, serializedJob: string): Promise<void>;
  listDlqJobs(key: string): Promise<string[]>;
  listAllDlqEntries(): Promise<{ key: string; jobs: string[] }[]>;
  replaceDlqJobs(key: string, serializedJobs: string[]): Promise<void>;

  publishEvent(payload: SSEEventPayload): Promise<void>;
  subscribeEvents(handler: (payload: SSEEventPayload) => void): () => void;

  ping(): Promise<boolean>;
}
