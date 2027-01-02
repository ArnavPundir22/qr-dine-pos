import crypto from "node:crypto";
import { getStore } from "@/lib/runtime";
import { getLifecycle } from "@/lib/runtime/lifecycle";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import {
  type TelegramDlqPayload,
} from "@/lib/notifications/dispatcher";
import { sendTelegramAlert } from "@/lib/notifications/telegram";
import {
  finalizeDlqReplay,
  listDlqJobs,
  pushToDlq,
  type DlqJob,
} from "./dlq";
import { getSheetsClient, isGoogleSheetsConfigured, withBackoff } from "./pool";

const MAX_TENANT_QUEUE = 50;
const MAX_GLOBAL_QUEUE = 200;

export class BackpressureError extends Error {
  readonly retryAfterSec = 5;
  constructor(message = "Write queue capacity reached; please retry shortly") {
    super(message);
    this.name = "BackpressureError";
  }
}

export interface AppendJobPayload {
  tabRange: string; // e.g. "Orders!A:W"
  values: (string | number | boolean)[][];
  recordId?: string;
  tab?: string;
}

export interface RowSafeUpdatePayload {
  tab: string; // e.g. "Orders"
  id: string;
  updateRangePrefix: string; // e.g. "Q" -> writes Q{row}:V{row}
  updateRangeEndCol: string; // e.g. "V"
  rowHint?: number;
  confirmedFreshAt?: number;
  values: (string | number | boolean)[];
}

interface QueuedWrite {
  job: DlqJob;
  run: () => Promise<void>;
}

class SheetWriteQueue {
  private queues = new Map<string, QueuedWrite[]>();
  private running = new Set<string>();
  private rowIndexCache = new Map<string, { row: number; confirmedAt: number }>();
  private lastWriteAt = new Map<string, number>();
  private replayStarted = false;
  private lifecycleRegistered = false;

  init(): void {
    this.ensureInit();
  }

  private ensureInit() {
    if (!this.lifecycleRegistered) {
      this.lifecycleRegistered = true;
      getLifecycle().onShutdown(async () => {
        await this.flushPendingToDlqOnShutdown();
      });
    }
    if (!this.replayStarted && typeof setInterval !== "undefined") {
      this.replayStarted = true;
      if (process.env.NODE_ENV !== "test") {
        const bootTimer = setTimeout(() => {
          void this.replayAllDlq();
        }, 4_000);
        if (typeof bootTimer.unref === "function") bootTimer.unref();
      }
      const timer = setInterval(() => {
        void this.replayAllDlq();
      }, 30_000);
      if (typeof timer.unref === "function") timer.unref();
    }
  }

  async getLastWriteTime(slug: string): Promise<number> {
    const local = this.lastWriteAt.get(slug) ?? 0;
    const store = getStore();
    if (store.mode === "redis") {
      const shared = await store.getJson<number>(`write:at:${slug}`);
      return Math.max(local, shared ?? 0);
    }
    return local;
  }

  private markWriteTime(slug: string): void {
    const now = Date.now();
    this.lastWriteAt.set(slug, now);
    const store = getStore();
    if (store.mode === "redis") {
      void store.setJson(`write:at:${slug}`, now, 300).catch(() => {});
    }
  }

  async getRowHint(
    slug: string,
    tab: string,
    id: string,
  ): Promise<{ row: number; confirmedAt: number } | undefined> {
    const key = `${slug}:${tab}:${id}`;
    const local = this.rowIndexCache.get(key);
    if (local) return local;
    const store = getStore();
    if (store.mode === "redis") {
      const shared = await store.getJson<{ row: number; confirmedAt: number }>(`rowhint:${key}`);
      if (shared) {
        this.rowIndexCache.set(key, shared);
        return shared;
      }
    }
    return undefined;
  }

  setRowHint(slug: string, tab: string, id: string, row: number): void {
    const key = `${slug}:${tab}:${id}`;
    const hint = { row, confirmedAt: Date.now() };
    this.rowIndexCache.set(key, hint);
    const store = getStore();
    if (store.mode === "redis") {
      void store.setJson(`rowhint:${key}`, hint, 3600).catch(() => {});
    }
  }

  async invalidateRowHints(slug: string, tab: string, recordIds: string[]): Promise<void> {
    const prefix = `${slug}:${tab}:`;
    for (const k of this.rowIndexCache.keys()) {
      if (k.startsWith(prefix)) this.rowIndexCache.delete(k);
    }
    const store = getStore();
    if (store.mode === "redis" && recordIds.length > 0) {
      await Promise.all(recordIds.map((id) => store.del(`rowhint:${prefix}${id}`).catch(() => {})));
    }
  }

  getQueuedJobsForSlug(slug: string): DlqJob[] {
    const out: DlqJob[] = [];
    for (const q of this.queues.values()) {
      for (const item of q) {
        if (item.job.slug === slug) out.push(item.job);
      }
    }
    return out;
  }

  async waitForSheetIdle(sheetId: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (
      (this.running.has(sheetId) || (this.queues.get(sheetId)?.length ?? 0) > 0) &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  private getGlobalDepth(): number {
    let total = 0;
    for (const q of this.queues.values()) total += q.length;
    return total;
  }

  async enqueueAppend(params: {
    slug: string;
    sheetId: string;
    saPoolKey: string;
    payload: AppendJobPayload;
    recordId?: string;
    tab?: string;
  }): Promise<void> {
    this.ensureInit();
    if (getLifecycle().isShuttingDown()) {
      throw new BackpressureError("Server shutting down");
    }

    const job: DlqJob = {
      id: crypto.randomUUID(),
      kind: "sheet_append",
      slug: params.slug,
      sheetId: params.sheetId,
      saPoolKey: params.saPoolKey,
      payload: {
        ...params.payload,
        ...(params.recordId ? { recordId: params.recordId } : {}),
        ...(params.tab ? { tab: params.tab } : {}),
      },
      attempts: 0,
      createdAt: new Date().toISOString(),
      lastError: "",
    };

    this.enqueueInternal(params.sheetId, {
      job,
      run: () => this.executeAppend(job),
    });
  }

  async enqueueRowSafeUpdate(params: {
    slug: string;
    sheetId: string;
    saPoolKey: string;
    payload: RowSafeUpdatePayload;
  }): Promise<void> {
    this.ensureInit();
    if (getLifecycle().isShuttingDown()) {
      throw new BackpressureError("Server shutting down");
    }

    const job: DlqJob = {
      id: crypto.randomUUID(),
      kind: "sheet_row_update",
      slug: params.slug,
      sheetId: params.sheetId,
      saPoolKey: params.saPoolKey,
      payload: params.payload,
      attempts: 0,
      createdAt: new Date().toISOString(),
      lastError: "",
    };

    this.enqueueInternal(params.sheetId, {
      job,
      run: () => this.executeRowSafeUpdate(job),
    });
  }

  private enqueueInternal(sheetId: string, item: QueuedWrite): void {
    const tenantQ = this.queues.get(sheetId) ?? [];
    if (tenantQ.length >= MAX_TENANT_QUEUE || this.getGlobalDepth() >= MAX_GLOBAL_QUEUE) {
      throw new BackpressureError();
    }
    tenantQ.push(item);
    this.queues.set(sheetId, tenantQ);
    void this.drainSheetQueue(sheetId);
  }

  private async drainSheetQueue(sheetId: string): Promise<void> {
    if (this.running.has(sheetId)) return;
    this.running.add(sheetId);

    try {
      while (true) {
        const q = this.queues.get(sheetId);
        if (!q || q.length === 0) break;
        const next = q.shift()!;
        try {
          await next.run();
          this.markWriteTime(next.job.slug);
        } catch (err) {
          this.markWriteTime(next.job.slug);
          next.job.attempts += 1;
          next.job.lastError = (err as Error)?.message ?? "Unknown Sheets write failure";
          await pushToDlq(next.job);
          void getSSEHub().publish(`staff:${next.job.slug}`, "system.sync_pending", {
            dlqId: next.job.id,
            message: "Google Sheets sync delayed; order preserved safely in DLQ.",
          });
        }
      }
    } finally {
      this.running.delete(sheetId);
    }
  }

  private async executeAppend(job: DlqJob): Promise<void> {
    if (!isGoogleSheetsConfigured() || !job.sheetId || job.sheetId.startsWith("demo-")) return;
    const sheets = getSheetsClient(job.saPoolKey);
    const payload = job.payload as AppendJobPayload;
    const resolvedTab = payload.tab || payload.tabRange.split("!")[0] || "";
    const resolvedRecordId =
      payload.recordId || (payload.values[0]?.[0] !== undefined ? String(payload.values[0][0]) : "");

    const res = await withBackoff(
      () =>
        sheets.spreadsheets.values.append({
          spreadsheetId: job.sheetId!,
          range: payload.tabRange,
          valueInputOption: "USER_ENTERED",
          insertDataOption: "INSERT_ROWS",
          requestBody: { values: payload.values },
        }),
      { operation: "values.append", slug: job.slug },
    );

    // Cache row hint from updatedRange (e.g. "Orders!A14:W14")
    const updatedRange = res.data.updates?.updatedRange;
    const match = updatedRange?.match(/![A-Z]+(\d+):/);
    if (match?.[1] && resolvedRecordId && resolvedTab) {
      this.setRowHint(job.slug, resolvedTab, resolvedRecordId, Number(match[1]));
    }
  }

  private async hasPendingAppendForRecord(
    sheetId: string | undefined,
    slug: string,
    recordId: string,
  ): Promise<boolean> {
    if (sheetId) {
      const queued = this.queues.get(sheetId) ?? [];
      for (const item of queued) {
        if (item.job.kind !== "sheet_append" || item.job.slug !== slug) continue;
        const p = item.job.payload as AppendJobPayload;
        const id = p.recordId || (p.values?.[0]?.[0] !== undefined ? String(p.values[0][0]) : "");
        if (id === recordId) return true;
      }
    }
    const dlqJobs = await listDlqJobs(slug);
    return dlqJobs.some((j) => {
      if (j.kind !== "sheet_append") return false;
      const p = j.payload as AppendJobPayload;
      const id = p.recordId || (p.values?.[0]?.[0] !== undefined ? String(p.values[0][0]) : "");
      return id === recordId;
    });
  }

  private async executeRowSafeUpdate(job: DlqJob): Promise<void> {
    if (!isGoogleSheetsConfigured() || !job.sheetId || job.sheetId.startsWith("demo-")) return;
    const sheets = getSheetsClient(job.saPoolKey);
    const payload = job.payload as RowSafeUpdatePayload;

    const cachedHint = await this.getRowHint(job.slug, payload.tab, payload.id);
    let targetRow = payload.rowHint ?? cachedHint?.row;
    const freshWithin60s =
      (payload.confirmedFreshAt && Date.now() - payload.confirmedFreshAt < 60_000) ||
      (cachedHint && Date.now() - cachedHint.confirmedAt < 60_000);

    if (targetRow && !freshWithin60s) {
      const check = await withBackoff(
        () =>
          sheets.spreadsheets.values.get({
            spreadsheetId: job.sheetId!,
            range: `${payload.tab}!A${targetRow}:A${targetRow}`,
          }),
        { operation: "rowVerify", slug: job.slug },
      );
      const cellVal = String(check.data.values?.[0]?.[0] ?? "").trim();
      if (cellVal !== payload.id) targetRow = undefined;
      else this.setRowHint(job.slug, payload.tab, payload.id, targetRow);
    }

    if (!targetRow) {
      const colScan = await withBackoff(
        () =>
          sheets.spreadsheets.values.get({
            spreadsheetId: job.sheetId!,
            range: `${payload.tab}!A2:A`,
          }),
        { operation: "rowRescan", slug: job.slug },
      );
      const rows = colScan.data.values ?? [];
      for (let i = 0; i < rows.length; i++) {
        if (String(rows[i]?.[0] ?? "").trim() === payload.id) {
          targetRow = i + 2;
          this.setRowHint(job.slug, payload.tab, payload.id, targetRow);
          break;
        }
      }
    }

    if (!targetRow) {
      // Preserve update in DLQ if initial append has not landed in Sheets yet
      if (await this.hasPendingAppendForRecord(job.sheetId, job.slug, payload.id)) {
        throw new Error(`Deferred update for ${payload.id}: initial append still pending in DLQ`);
      }
      // Record removed manually from active tab; avoid clobbering unrelated rows
      return;
    }

    await withBackoff(
      () =>
        sheets.spreadsheets.values.update({
          spreadsheetId: job.sheetId!,
          range: `${payload.tab}!${payload.updateRangePrefix}${targetRow}:${payload.updateRangeEndCol}${targetRow}`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: [payload.values] },
        }),
      { operation: "values.update", slug: job.slug },
    );
  }

  private async executeNotification(job: DlqJob): Promise<void> {
    const p = job.payload as Partial<TelegramDlqPayload> | undefined;
    if (p?.channel !== "telegram" || !p.chatId || !p.text) return;
    if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) {
      throw new Error("TELEGRAM_BOT_TOKEN unset");
    }
    const sent = await sendTelegramAlert({
      chatId: p.chatId,
      text: p.text,
      buttons: p.buttons,
    });
    if (sent.messageId && p.kind && p.targetId) {
      const store = getStore();
      const storeKey = `tg:msgs:${job.slug}:${p.kind}:${p.targetId}`;
      const existing =
        (await store.getJson<{ chatId: string; messageId: number; baseText: string; buttons: unknown[] }[]>(storeKey)) ??
        [];
      await store.setJson(
        storeKey,
        [...existing, { chatId: p.chatId, messageId: sent.messageId, baseText: p.text, buttons: sent.buttons }].slice(-10),
        86400,
      );
    }
  }

  async replaySlugDlq(slug: string): Promise<{ replayed: number; remaining: number }> {
    const store = getStore();
    return store.withLock(`dlq:replay:${slug}`, 60_000, async () => {
      const jobs = await listDlqJobs(slug);
      if (jobs.length === 0) return { replayed: 0, remaining: 0 };

      const ordered = [...jobs].sort((a, b) => {
        const rank = (k: DlqJob["kind"]) => (k === "sheet_append" ? 0 : k === "sheet_row_update" ? 1 : 2);
        return rank(a.kind) - rank(b.kind);
      });

      const attemptedIds = new Set(ordered.map((j) => j.id));
      const stillFailed: DlqJob[] = [];
      let replayed = 0;

      for (const job of ordered) {
        try {
          if (job.kind === "sheet_append") await this.executeAppend(job);
          else if (job.kind === "sheet_row_update") await this.executeRowSafeUpdate(job);
          else if (job.kind === "notification") await this.executeNotification(job);
          this.markWriteTime(slug);
          replayed += 1;
        } catch (err) {
          job.attempts += 1;
          job.lastError = (err as Error)?.message ?? "DLQ replay failed";
          // Expire undeliverable notification jobs after 10 attempts so /api/ready isn't permanently 503
          if (job.kind === "notification" && job.attempts >= 10) {
            console.warn(`[dlq] Dropping undeliverable notification ${job.id} after ${job.attempts} attempts: ${job.lastError}`);
            continue;
          }
          stillFailed.push(job);
        }
      }

      const remaining = await finalizeDlqReplay(slug, attemptedIds, stillFailed);
      return { replayed, remaining };
    });
  }

  private async replayAllDlq(): Promise<void> {
    const all = await listDlqJobs();
    const slugs = [...new Set(all.map((j) => j.slug))];
    for (const slug of slugs) {
      await this.replaySlugDlq(slug);
    }
  }

  private async flushPendingToDlqOnShutdown(): Promise<void> {
    for (const [sheetId, queue] of this.queues.entries()) {
      while (queue.length > 0) {
        const item = queue.shift()!;
        item.job.lastError = "Flushed during graceful shutdown";
        await pushToDlq(item.job);
      }
      this.queues.delete(sheetId);
    }
  }
}

const globalForWQ = globalThis as unknown as { __qrDineWriteQueue?: SheetWriteQueue };

export function getWriteQueue(): SheetWriteQueue {
  if (!globalForWQ.__qrDineWriteQueue) {
    globalForWQ.__qrDineWriteQueue = new SheetWriteQueue();
  }
  return globalForWQ.__qrDineWriteQueue;
}
