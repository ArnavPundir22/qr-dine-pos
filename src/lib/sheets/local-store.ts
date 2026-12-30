import fs from "node:fs";
import path from "node:path";
import type {
  FeedbackRecord,
  OrderRecord,
  TenantRecord,
  VenueSnapshot,
  WaiterCallRecord,
} from "@/lib/domain/schemas";

export interface LocalActiveState {
  orders: OrderRecord[];
  calls: WaiterCallRecord[];
  feedback: FeedbackRecord[];
}

function getBaseDataDir(): string {
  const configured = process.env.DATA_DIR?.trim();
  if (configured) return configured;
  return path.join(process.cwd(), "data", "local");
}

function sanitizeSlug(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9-_]/g, "_");
}

function readJsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function readLocalTenants(): TenantRecord[] {
  return readJsonFile<TenantRecord[]>(path.join(getBaseDataDir(), "tenants.json")) ?? [];
}

export function writeLocalTenants(tenants: TenantRecord[]): void {
  writeJsonAtomic(path.join(getBaseDataDir(), "tenants.json"), tenants);
}

export function readLocalVenueSnapshot(slug: string): VenueSnapshot | null {
  const filePath = path.join(getBaseDataDir(), "venues", `${sanitizeSlug(slug)}.json`);
  return readJsonFile<VenueSnapshot>(filePath);
}

export function writeLocalVenueSnapshot(slug: string, snapshot: VenueSnapshot): void {
  const filePath = path.join(getBaseDataDir(), "venues", `${sanitizeSlug(slug)}.json`);
  writeJsonAtomic(filePath, snapshot);
}

export function readLocalActiveState(slug: string): LocalActiveState {
  const filePath = path.join(getBaseDataDir(), "active", `${sanitizeSlug(slug)}.json`);
  return (
    readJsonFile<LocalActiveState>(filePath) ?? {
      orders: [],
      calls: [],
      feedback: [],
    }
  );
}

export function writeLocalActiveState(slug: string, state: LocalActiveState): void {
  const filePath = path.join(getBaseDataDir(), "active", `${sanitizeSlug(slug)}.json`);
  writeJsonAtomic(filePath, state);
}

export function readObservedTelegramChats<T>(): T[] {
  if (process.env.VITEST && !process.env.DATA_DIR?.trim()) return [];
  const filePath = path.join(getBaseDataDir(), "telegram-chats.json");
  return readJsonFile<T[]>(filePath) ?? [];
}

export function writeObservedTelegramChats(chats: unknown[]): void {
  if (process.env.VITEST && !process.env.DATA_DIR?.trim()) return;
  const filePath = path.join(getBaseDataDir(), "telegram-chats.json");
  writeJsonAtomic(filePath, chats);
}
