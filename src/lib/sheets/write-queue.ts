import crypto from "node:crypto";
import { getLifecycle } from "@/lib/runtime/lifecycle";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { listDlqJobs, pushToDlq, replaceDlqJobsForSlug, type DlqJob } from "./dlq";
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

  private ensureInit() {
    if (!this.lifecycleRegistered) {
      this.lifecycleRegistered = true;
      getLifecycle().onShutdown(async () => {
        await this.flushPendingToDlqOnShutdown();
      });
    }
    if (!this.replayStarted && typeof setInterval !== "undefined") {
      this.replayStarted = true;
      const timer = setInterval(() => {
        void this.replayAllDlq();
      }, 30_000);
      if (typeof timer.unref === "function") timer.unref();
    }
  }

  getLastWriteTime(slug: string): number {
    return this.lastWriteAt.get(slug) ?? 0;
  }

  getRowHint(slug: string, tab: string, id: string): { row: number; confirmedAt: number } | undefined {
    return this.rowIndexCache.get(`${slug}:${tab}:${id}`);
  }

  setRowHint(slug: string, tab: string, id: string, row: number): void {
    this.rowIndexCache.set(`${slug}:${tab}:${id}`, { row, confirmedAt: Date.now() });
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
      payload: params.payload,
      attempts: 0,
      createdAt: new Date().toISOString(),
      lastError: "",
    };

    this.enqueueInternal(params.sheetId, {
      job,
      run: () => this.executeAppend(job, params.recordId, params.tab),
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
          this.lastWriteAt.set(next.job.slug, Date.now());
        } catch (err) {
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

  private async executeAppend(job: DlqJob, recordId?: string, tab?: string): Promise<void> {
    if (!isGoogleSheetsConfigured() || !job.sheetId || job.sheetId.startsWith("demo-")) return;
    const sheets = getSheetsClient(job.saPoolKey);
    const payload = job.payload as AppendJobPayload;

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
    if (match?.[1] && recordId && tab) {
      this.setRowHint(job.slug, tab, recordId, Number(match[1]));
    }
  }

  private async executeRowSafeUpdate(job: DlqJob): Promise<void> {
    if (!isGoogleSheetsConfigured() || !job.sheetId || job.sheetId.startsWith("demo-")) return;
    const sheets = getSheetsClient(job.saPoolKey);
    const payload = job.payload as RowSafeUpdatePayload;

    const cachedHint = this.getRowHint(job.slug, payload.tab, payload.id);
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

  async replaySlugDlq(slug: string): Promise<{ replayed: number; remaining: number }> {
    const jobs = await listDlqJobs(slug);
    const sheetJobs = jobs.filter(
      (j) => j.kind === "sheet_append" || j.kind === "sheet_row_update",
    );
    const otherJobs = jobs.filter(
      (j) => j.kind !== "sheet_append" && j.kind !== "sheet_row_update",
    );
    if (sheetJobs.length === 0) return { replayed: 0, remaining: otherJobs.length };

    const stillFailed: DlqJob[] = [];
    let replayed = 0;

    for (const job of sheetJobs) {
      try {
        if (job.kind === "sheet_append") await this.executeAppend(job);
        else await this.executeRowSafeUpdate(job);
        replayed += 1;
      } catch (err) {
        job.attempts += 1;
        job.lastError = (err as Error)?.message ?? "DLQ replay failed";
        stillFailed.push(job);
      }
    }

    await replaceDlqJobsForSlug(slug, [...otherJobs, ...stillFailed]);
    return { replayed, remaining: otherJobs.length + stillFailed.length };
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
