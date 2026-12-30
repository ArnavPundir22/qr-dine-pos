import { MemoryStore } from "./memory-store";
import { RedisStore } from "./redis-store";
import type { StoreAdapter } from "./store";

const globalForStore = globalThis as unknown as {
  __qrDineStore?: StoreAdapter;
};

export function getStore(): StoreAdapter {
  if (!globalForStore.__qrDineStore) {
    const redisUrl = process.env.REDIS_URL?.trim();
    globalForStore.__qrDineStore = redisUrl ? new RedisStore(redisUrl) : new MemoryStore();
  }
  return globalForStore.__qrDineStore;
}
