import {
  createDemoConfig,
  createDemoCoupons,
  createDemoMenu,
  createDemoTables,
  createInitialDemoOrders,
  createInitialDemoWaiterCalls,
  DEMO_SLUG,
} from "@/lib/demo/seed";
import { createInitialVenueSnapshot } from "@/lib/domain/defaults";
import type {
  CouponRecord,
  DirtyRowWarning,
  FeedbackRecord,
  MenuItem,
  OrderRecord,
  TableRecord,
  TenantRecord,
  VenueConfig,
  VenueSnapshot,
  WaiterCallRecord,
} from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import {
  readLocalActiveState,
  readLocalVenueSnapshot,
  writeLocalActiveState,
  writeLocalVenueSnapshot,
  type LocalActiveState,
} from "./local-store";
import {
  parseConfigRows,
  parseCouponsRows,
  parseFeedbackOrderIds,
  parseMenuRows,
  parseOrdersRows,
  parseTablesRows,
  parseWaiterCallsRows,
  sanitizeForSheet,
} from "./parser";
import { getSheetsClient, isGoogleSheetsConfigured, withBackoff } from "./pool";
import { listDlqJobs, type DlqJob } from "./dlq";
import { syncConfigTabDropdowns } from "./dropdowns";
import { loadSnapshotReplica, saveSnapshotReplica } from "./snapshot-replica";
import { resolveTenant } from "./tenant-resolver";
import { getWriteQueue, type AppendJobPayload, type RowSafeUpdatePayload } from "./write-queue";

const SNAPSHOT_CACHE_TTL_SEC = 60;
const ACTIVE_CACHE_TTL_SEC = 3600;
const RECONCILE_INTERVAL_MS = 60_000;

const lastReconcileAt = new Map<string, number>();

async function getLastReconcileTime(slug: string): Promise<number> {
  const local = lastReconcileAt.get(slug) ?? 0;
  const store = getStore();
  if (store.mode === "redis") {
    const shared = await store.getJson<number>(`recon:at:${slug}`);
    return Math.max(local, shared ?? 0);
  }
  return local;
}

function markReconcileTime(slug: string): void {
  const now = Date.now();
  lastReconcileAt.set(slug, now);
  const store = getStore();
  if (store.mode === "redis") {
    void store.setJson(`recon:at:${slug}`, now, 300).catch(() => {});
  }
}

async function replaceSheetTabRows(params: {
  sheets: ReturnType<typeof getSheetsClient>;
  spreadsheetId: string;
  slug: string;
  tab: string;
  endCol: string;
  rows: (string | number | boolean)[][];
  prevTotalRows: number;
}): Promise<void> {
  const { sheets, spreadsheetId, slug, tab, endCol, rows, prevTotalRows } = params;
  // Write new rows first so an update failure never leaves an empty Sheet tab
  await withBackoff(
    () =>
      sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${tab}!A1`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: rows },
      }),
    { operation: `write${tab}`, slug },
  );

  if (prevTotalRows > rows.length) {
    await withBackoff(
      () =>
        sheets.spreadsheets.values.clear({
          spreadsheetId,
          range: `${tab}!A${rows.length + 1}:${endCol}`,
        }),
      { operation: `trim${tab}`, slug },
    );
  }
}

export function isDemoTenant(tenant: Pick<TenantRecord, "slug" | "sheetId">): boolean {
  return tenant.slug === DEMO_SLUG && tenant.sheetId.startsWith("demo-");
}

export function isSheetBackedTenant(tenant: Pick<TenantRecord, "slug" | "sheetId">): boolean {
  return (
    !isDemoTenant(tenant) &&
    tenant.sheetId !== "local" &&
    !tenant.sheetId.startsWith("local-") &&
    isGoogleSheetsConfigured()
  );
}

export async function getVenueSnapshot(
  slug: string,
  bypassCache = false,
): Promise<VenueSnapshot | null> {
  const tenant = await resolveTenant(slug);
  if (!tenant) return null;

  const store = getStore();
  const cacheKey = `venue:snap:${tenant.slug}`;
  if (!bypassCache) {
    const cached = await store.getJson<VenueSnapshot>(cacheKey);
    if (cached) return cached;
  }

  return store.singleFlight(`sf:${cacheKey}`, async () => {
    if (isDemoTenant(tenant)) {
      const demoStored = await store.getJson<VenueSnapshot>(`demo:venue:${tenant.slug}`);
      if (demoStored) {
        await store.setJson(cacheKey, demoStored, SNAPSHOT_CACHE_TTL_SEC);
        return demoStored;
      }
      const demoSnap: VenueSnapshot = {
        config: createDemoConfig(),
        tables: createDemoTables(),
        menu: createDemoMenu(),
        coupons: createDemoCoupons(),
        warnings: [],
        loadedAt: new Date().toISOString(),
      };
      await store.setJson(`demo:venue:${tenant.slug}`, demoSnap, 86400 * 30);
      await store.setJson(cacheKey, demoSnap, SNAPSHOT_CACHE_TTL_SEC);
      await seedDemoActiveStateIfNeeded(tenant.slug);
      return demoSnap;
    }

    if (!isSheetBackedTenant(tenant)) {
      let localSnap = readLocalVenueSnapshot(tenant.slug);
      if (!localSnap) {
        localSnap = createInitialVenueSnapshot(tenant);
        writeLocalVenueSnapshot(tenant.slug, localSnap);
      }
      const localActive = readLocalActiveState(tenant.slug);
      await store.seedFeedbackOrders(
        tenant.slug,
        localActive.feedback.map((f) => f.orderId),
      );
      await store.setJson(cacheKey, localSnap, SNAPSHOT_CACHE_TTL_SEC);
      return localSnap;
    }

    try {
      const sheets = getSheetsClient(tenant.saPoolKey);
      const coldBoot = !(await store.getJson<boolean>(`venue:booted:${tenant.slug}`));
      const ranges = coldBoot
        ? ["Config!A:B", "Tables!A:F", "Menu!A:M", "Coupons!A:G", "Feedback!C2:C"]
        : ["Config!A:B", "Tables!A:F", "Menu!A:M", "Coupons!A:G"];

      const res = await withBackoff(
        () =>
          sheets.spreadsheets.values.batchGet({
            spreadsheetId: tenant.sheetId,
            ranges,
          }),
        { operation: "venueBootstrapBatchGet", slug: tenant.slug },
      );

      const valueRanges = res.data.valueRanges ?? [];
      const warnings: DirtyRowWarning[] = [];
      const config = parseConfigRows(valueRanges[0]?.values ?? []);
      const tables = parseTablesRows(valueRanges[1]?.values ?? [], warnings);
      const menu = parseMenuRows(valueRanges[2]?.values ?? [], warnings);
      const coupons = parseCouponsRows(valueRanges[3]?.values ?? [], warnings);

      if (coldBoot) {
        const fbOrderIds = parseFeedbackOrderIds(valueRanges[4]?.values ?? []);
        await store.seedFeedbackOrders(tenant.slug, fbOrderIds);
        await store.setJson(`venue:booted:${tenant.slug}`, true, 86400);
      }

      const snapshot: VenueSnapshot = {
        config,
        tables,
        menu,
        coupons,
        warnings,
        loadedAt: new Date().toISOString(),
      };

      await store.setJson(cacheKey, snapshot, SNAPSHOT_CACHE_TTL_SEC);
      void saveSnapshotReplica(tenant.slug, snapshot);
      return snapshot;
    } catch (err) {
      const fallback = await loadSnapshotReplica(tenant.slug);
      if (fallback) {
        await store.setJson(cacheKey, fallback, 15);
        return fallback;
      }
      throw err;
    }
  });
}

async function seedDemoActiveStateIfNeeded(slug: string): Promise<void> {
  const store = getStore();
  const existingOrders = await store.getJson<OrderRecord[]>(`active:orders:${slug}`);
  if (!existingOrders) {
    await store.setJson(`active:orders:${slug}`, createInitialDemoOrders(), ACTIVE_CACHE_TTL_SEC * 24);
  }
  const existingCalls = await store.getJson<WaiterCallRecord[]>(`active:calls:${slug}`);
  if (!existingCalls) {
    await store.setJson(
      `active:calls:${slug}`,
      createInitialDemoWaiterCalls(),
      ACTIVE_CACHE_TTL_SEC * 24,
    );
  }
}

async function persistLocalActivePatch(
  slug: string,
  patch: Partial<Pick<LocalActiveState, "orders" | "calls" | "feedback">>,
): Promise<void> {
  // Serialize reads/writes to shared data/local/active/{slug}.json across orders, calls, and feedback
  await getStore().withLock(`local:active:${slug}`, 15_000, async () => {
    const localState = readLocalActiveState(slug);
    writeLocalActiveState(slug, { ...localState, ...patch });
  });
}

export async function getActiveOrdersAndCalls(
  tenant: TenantRecord,
  forceReconcile = false,
): Promise<{ orders: OrderRecord[]; calls: WaiterCallRecord[] }> {
  const store = getStore();
  const ordersKey = `active:orders:${tenant.slug}`;
  const callsKey = `active:calls:${tenant.slug}`;

  if (isDemoTenant(tenant)) {
    await seedDemoActiveStateIfNeeded(tenant.slug);
    const [orders, calls] = await Promise.all([
      store.getJson<OrderRecord[]>(ordersKey),
      store.getJson<WaiterCallRecord[]>(callsKey),
    ]);
    return { orders: orders ?? [], calls: calls ?? [] };
  }

  if (!isSheetBackedTenant(tenant)) {
    const [cachedOrders, cachedCalls] = await Promise.all([
      store.getJson<OrderRecord[]>(ordersKey),
      store.getJson<WaiterCallRecord[]>(callsKey),
    ]);
    if (cachedOrders && cachedCalls) {
      return { orders: cachedOrders, calls: cachedCalls };
    }
    const localState = await store.withLock(`local:active:${tenant.slug}`, 15_000, async () =>
      readLocalActiveState(tenant.slug),
    );
    await Promise.all([
      store.setJson(ordersKey, localState.orders, ACTIVE_CACHE_TTL_SEC * 24),
      store.setJson(callsKey, localState.calls, ACTIVE_CACHE_TTL_SEC * 24),
      store.setJson(`active:feedback:${tenant.slug}`, localState.feedback, ACTIVE_CACHE_TTL_SEC * 24),
    ]);
    return { orders: localState.orders, calls: localState.calls };
  }

  const [cachedOrders, cachedCalls] = await Promise.all([
    store.getJson<OrderRecord[]>(ordersKey),
    store.getJson<WaiterCallRecord[]>(callsKey),
  ]);

  const now = Date.now();
  const [lastRecon, lastWrite, sseActive] = await Promise.all([
    getLastReconcileTime(tenant.slug),
    getWriteQueue().getLastWriteTime(tenant.slug),
    getSSEHub().hasClusterSubscribers(`staff:${tenant.slug}`),
  ]);

  const shouldFetchFromSheets =
    forceReconcile ||
    !cachedOrders ||
    !cachedCalls ||
    (sseActive && now - lastRecon > RECONCILE_INTERVAL_MS && now - lastWrite > 15_000);

  if (!shouldFetchFromSheets) {
    return { orders: cachedOrders, calls: cachedCalls };
  }

  return store.singleFlight(`sf:reconcile:${tenant.slug}`, async () => {
    const sheets = getSheetsClient(tenant.saPoolKey);
    const res = await withBackoff(
      () =>
        sheets.spreadsheets.values.batchGet({
          spreadsheetId: tenant.sheetId,
          ranges: ["Orders!A:W", "Waiter_Calls!A:I"],
        }),
      { operation: "reconcileOrdersAndCalls", slug: tenant.slug },
    );

    const allOrders = parseOrdersRows(res.data.valueRanges?.[0]?.values ?? []);
    const allCalls = parseWaiterCallsRows(res.data.valueRanges?.[1]?.values ?? []);

    const wq = getWriteQueue();
    for (const o of allOrders) {
      if (o.rowNumber) wq.setRowHint(tenant.slug, "Orders", o.orderId, o.rowNumber);
    }
    for (const c of allCalls) {
      if (c.rowNumber) wq.setRowHint(tenant.slug, "Waiter_Calls", c.callId, c.rowNumber);
    }

    // Preserve un-flushed WriteQueue & DLQ orders/calls/status transitions across 60s reconciles
    const dlqPending = await listDlqJobs(tenant.slug);
    const pendingJobs: DlqJob[] = [...dlqPending, ...wq.getQueuedJobsForSlug(tenant.slug)].sort(
      (a, b) => {
        if (a.kind !== b.kind) return a.kind === "sheet_append" ? -1 : 1;
        return a.createdAt.localeCompare(b.createdAt);
      },
    );

    for (const job of pendingJobs) {
      if (job.kind === "sheet_append") {
        const p = job.payload as AppendJobPayload;
        const tab = p.tab || p.tabRange.split("!")[0] || "";
        if (tab === "Orders") {
          const parsedPending = parseOrdersRows([["header"], ...p.values]);
          for (const rec of parsedPending) {
            rec.rowNumber = undefined;
            if (!allOrders.some((o) => o.orderId === rec.orderId)) {
              allOrders.push(rec);
            }
          }
        } else if (tab === "Waiter_Calls") {
          const parsedPending = parseWaiterCallsRows([["header"], ...p.values]);
          for (const rec of parsedPending) {
            rec.rowNumber = undefined;
            if (!allCalls.some((c) => c.callId === rec.callId)) {
              allCalls.push(rec);
            }
          }
        }
      } else if (job.kind === "sheet_row_update") {
        const p = job.payload as RowSafeUpdatePayload;
        if (p.tab === "Orders") {
          const target = allOrders.find((o) => o.orderId === p.id);
          if (target && p.updateRangePrefix === "Q" && p.values.length >= 6) {
            target.status = String(p.values[0]) as OrderRecord["status"];
            target.paymentStatus = String(p.values[1]) as OrderRecord["paymentStatus"];
            target.paymentMethod = String(p.values[2]) as OrderRecord["paymentMethod"];
            target.paymentTxnId = String(p.values[3] ?? "").replace(/^'/, "");
            target.updatedAt = String(p.values[4] ?? target.updatedAt);
            target.kotPrinted = p.values[5] === true || String(p.values[5]).toUpperCase() === "TRUE";
          }
        } else if (p.tab === "Waiter_Calls") {
          const target = allCalls.find((c) => c.callId === p.id);
          if (target && p.updateRangePrefix === "G" && p.values.length >= 3) {
            target.status = String(p.values[0]) as WaiterCallRecord["status"];
            target.handledBy = String(p.values[1] ?? "").replace(/^'/, "");
            target.resolvedAt = String(p.values[2] ?? "");
          }
        }
      }
    }

    // Keep newest orders & waiter calls first across UI surfaces while preserving rowNumber hints
    allOrders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    allCalls.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    markReconcileTime(tenant.slug);
    await Promise.all([
      store.setJson(ordersKey, allOrders, ACTIVE_CACHE_TTL_SEC),
      store.setJson(callsKey, allCalls, ACTIVE_CACHE_TTL_SEC),
    ]);

    return { orders: allOrders, calls: allCalls };
  });
}

export async function getOrderById(
  tenant: TenantRecord,
  orderId: string,
): Promise<OrderRecord | null> {
  const { orders } = await getActiveOrdersAndCalls(tenant);
  return orders.find((o) => o.orderId === orderId) ?? null;
}

export async function createOrderRecord(
  tenant: TenantRecord,
  order: OrderRecord,
): Promise<void> {
  const store = getStore();
  await store.withLock(`orders:${tenant.slug}`, 25_000, async () => {
    const { orders } = await getActiveOrdersAndCalls(tenant);
    const next = [order, ...orders];

    // Persist or enqueue BEFORE updating active cache so BackpressureError never leaves phantom records
    if (!isDemoTenant(tenant) && !isSheetBackedTenant(tenant)) {
      await persistLocalActivePatch(tenant.slug, { orders: next });
    } else if (isSheetBackedTenant(tenant)) {
      await getWriteQueue().enqueueAppend({
        slug: tenant.slug,
        sheetId: tenant.sheetId,
        saPoolKey: tenant.saPoolKey,
        recordId: order.orderId,
        tab: "Orders",
        payload: {
          tabRange: "Orders!A:W",
          values: [
            [
              order.orderId,
              order.createdAt,
              order.localDate,
              order.tableId,
              sanitizeForSheet(order.tableLabel),
              sanitizeForSheet(order.customerName),
              sanitizeForSheet(order.customerPhone),
              JSON.stringify(order.items),
              sanitizeForSheet(order.itemsSummary),
              order.subtotal,
              order.discountAmount,
              sanitizeForSheet(order.couponCode),
              order.tax,
              order.serviceCharge,
              order.total,
              sanitizeForSheet(order.orderNote),
              order.status,
              order.paymentStatus,
              order.paymentMethod,
              sanitizeForSheet(order.paymentTxnId),
              order.updatedAt,
              order.kotPrinted,
              order.idempotencyKey,
            ],
          ],
        },
      });
    }

    await store.setJson(`active:orders:${tenant.slug}`, next, ACTIVE_CACHE_TTL_SEC * 24);
  });
}

export async function updateOrderRecord(
  tenant: TenantRecord,
  orderId: string,
  updater: (current: OrderRecord) => OrderRecord,
): Promise<OrderRecord | null> {
  const store = getStore();
  return store.withLock(`orders:${tenant.slug}`, 25_000, async () => {
    const { orders } = await getActiveOrdersAndCalls(tenant);
    const idx = orders.findIndex((o) => o.orderId === orderId);
    if (idx === -1) return null;

    const current = orders[idx]!;
    const updated = updater(current);
    if (updated === current) return updated;

    const nextOrders = [...orders];
    nextOrders[idx] = updated;

    if (!isDemoTenant(tenant) && !isSheetBackedTenant(tenant)) {
      await persistLocalActivePatch(tenant.slug, { orders: nextOrders });
    } else if (isSheetBackedTenant(tenant)) {
      const wq = getWriteQueue();
      const hint = await wq.getRowHint(tenant.slug, "Orders", orderId);
      await wq.enqueueRowSafeUpdate({
        slug: tenant.slug,
        sheetId: tenant.sheetId,
        saPoolKey: tenant.saPoolKey,
        payload: {
          tab: "Orders",
          id: orderId,
          updateRangePrefix: "Q",
          updateRangeEndCol: "V",
          rowHint: updated.rowNumber ?? hint?.row,
          confirmedFreshAt: hint?.confirmedAt,
          values: [
            updated.status,
            updated.paymentStatus,
            updated.paymentMethod,
            sanitizeForSheet(updated.paymentTxnId),
            updated.updatedAt,
            updated.kotPrinted,
          ],
        },
      });
    }

    await store.setJson(`active:orders:${tenant.slug}`, nextOrders, ACTIVE_CACHE_TTL_SEC * 24);
    return updated;
  });
}

export async function createWaiterCallRecord(
  tenant: TenantRecord,
  call: WaiterCallRecord,
): Promise<void> {
  const store = getStore();
  await store.withLock(`calls:${tenant.slug}`, 25_000, async () => {
    const { calls } = await getActiveOrdersAndCalls(tenant);
    const next = [call, ...calls];

    if (!isDemoTenant(tenant) && !isSheetBackedTenant(tenant)) {
      await persistLocalActivePatch(tenant.slug, { calls: next });
    } else if (isSheetBackedTenant(tenant)) {
      await getWriteQueue().enqueueAppend({
        slug: tenant.slug,
        sheetId: tenant.sheetId,
        saPoolKey: tenant.saPoolKey,
        recordId: call.callId,
        tab: "Waiter_Calls",
        payload: {
          tabRange: "Waiter_Calls!A:I",
          values: [
            [
              call.callId,
              call.createdAt,
              call.tableId,
              sanitizeForSheet(call.tableLabel),
              call.requestType,
              sanitizeForSheet(call.note),
              call.status,
              sanitizeForSheet(call.handledBy),
              call.resolvedAt,
            ],
          ],
        },
      });
    }

    await store.setJson(`active:calls:${tenant.slug}`, next, ACTIVE_CACHE_TTL_SEC * 24);
  });
}

export async function updateWaiterCallRecord(
  tenant: TenantRecord,
  callId: string,
  updater: (current: WaiterCallRecord) => WaiterCallRecord,
): Promise<WaiterCallRecord | null> {
  const store = getStore();
  return store.withLock(`calls:${tenant.slug}`, 25_000, async () => {
    const { calls } = await getActiveOrdersAndCalls(tenant);
    const idx = calls.findIndex((c) => c.callId === callId);
    if (idx === -1) return null;

    const current = calls[idx]!;
    const updated = updater(current);
    if (updated === current) return updated;

    const nextCalls = [...calls];
    nextCalls[idx] = updated;

    if (!isDemoTenant(tenant) && !isSheetBackedTenant(tenant)) {
      await persistLocalActivePatch(tenant.slug, { calls: nextCalls });
    } else if (isSheetBackedTenant(tenant)) {
      const wq = getWriteQueue();
      const hint = await wq.getRowHint(tenant.slug, "Waiter_Calls", callId);
      await wq.enqueueRowSafeUpdate({
        slug: tenant.slug,
        sheetId: tenant.sheetId,
        saPoolKey: tenant.saPoolKey,
        payload: {
          tab: "Waiter_Calls",
          id: callId,
          updateRangePrefix: "G",
          updateRangeEndCol: "I",
          rowHint: updated.rowNumber ?? hint?.row,
          confirmedFreshAt: hint?.confirmedAt,
          values: [updated.status, sanitizeForSheet(updated.handledBy), updated.resolvedAt],
        },
      });
    }

    await store.setJson(`active:calls:${tenant.slug}`, nextCalls, ACTIVE_CACHE_TTL_SEC * 24);
    return updated;
  });
}

export async function createFeedbackRecord(
  tenant: TenantRecord,
  feedback: FeedbackRecord,
): Promise<void> {
  const store = getStore();
  await store.withLock(`feedback:${tenant.slug}`, 20_000, async () => {
    const listKey = `active:feedback:${tenant.slug}`;
    // Load via listFeedbackRecords so cold/expired cache retains full history
    const existing = await listFeedbackRecords(tenant);
    const next = [feedback, ...existing];

    if (!isDemoTenant(tenant) && !isSheetBackedTenant(tenant)) {
      await persistLocalActivePatch(tenant.slug, { feedback: next });
    } else if (isSheetBackedTenant(tenant)) {
      await getWriteQueue().enqueueAppend({
        slug: tenant.slug,
        sheetId: tenant.sheetId,
        saPoolKey: tenant.saPoolKey,
        payload: {
          tabRange: "Feedback!A:F",
          values: [
            [
              feedback.feedbackId,
              feedback.createdAt,
              feedback.orderId,
              feedback.tableId,
              feedback.rating,
              sanitizeForSheet(feedback.comment),
            ],
          ],
        },
      });
    }

    await store.markFeedback(tenant.slug, feedback.orderId);
    await store.setJson(listKey, next, ACTIVE_CACHE_TTL_SEC * 24);
  });
}

export async function listFeedbackRecords(tenant: TenantRecord): Promise<FeedbackRecord[]> {
  const store = getStore();
  const listKey = `active:feedback:${tenant.slug}`;
  const cached = await store.getJson<FeedbackRecord[]>(listKey);
  if (cached) return cached;

  if (isDemoTenant(tenant)) {
    return [];
  }

  if (!isSheetBackedTenant(tenant)) {
    const localState = await store.withLock(`local:active:${tenant.slug}`, 15_000, async () =>
      readLocalActiveState(tenant.slug),
    );
    await store.setJson(listKey, localState.feedback, ACTIVE_CACHE_TTL_SEC * 24);
    return localState.feedback;
  }

  const sheets = getSheetsClient(tenant.saPoolKey);
  const res = await withBackoff(
    () => sheets.spreadsheets.values.get({ spreadsheetId: tenant.sheetId, range: "Feedback!A:F" }),
    { operation: "listFeedback", slug: tenant.slug },
  );
  const rows = res.data.values ?? [];
  const items: FeedbackRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !r[0]) continue;
    items.push({
      feedbackId: String(r[0]),
      createdAt: String(r[1] ?? ""),
      orderId: String(r[2] ?? ""),
      tableId: String(r[3] ?? ""),
      rating: Number(r[4] ?? 5),
      comment: String(r[5] ?? ""),
    });
  }
  await store.setJson(listKey, items, ACTIVE_CACHE_TTL_SEC);
  return items;
}

export async function saveVenueTabUpdate(
  tenant: TenantRecord,
  part: {
    menu?: MenuItem[];
    tables?: TableRecord[];
    coupons?: CouponRecord[];
    config?: VenueConfig;
  },
): Promise<VenueSnapshot> {
  const store = getStore();
  // Write + trim runs two sequential withBackoff calls (~15-30s worst case), so hold a 45s lock lease
  return store.withLock(`venue:${tenant.slug}`, 45_000, async () => {
    const current = (await getVenueSnapshot(tenant.slug))!;
    const updated: VenueSnapshot = {
      ...current,
      ...(part.menu ? { menu: part.menu } : {}),
      ...(part.tables ? { tables: part.tables } : {}),
      ...(part.coupons ? { coupons: part.coupons } : {}),
      ...(part.config ? { config: part.config } : {}),
      loadedAt: new Date().toISOString(),
    };

    // Persist to Sheets / local store BEFORE overwriting snapshot cache
    if (isDemoTenant(tenant)) {
      await store.setJson(`demo:venue:${tenant.slug}`, updated, 86400 * 30);
      await store.setJson(`venue:snap:${tenant.slug}`, updated, SNAPSHOT_CACHE_TTL_SEC);
      return updated;
    }
    if (!isSheetBackedTenant(tenant)) {
      writeLocalVenueSnapshot(tenant.slug, updated);
      await store.setJson(`venue:snap:${tenant.slug}`, updated, SNAPSHOT_CACHE_TTL_SEC);
      return updated;
    }

    const sheets = getSheetsClient(tenant.saPoolKey);

    if (part.menu) {
      const header = [
        "item_id",
        "category",
        "name",
        "description",
        "price",
        "diet_type",
        "image_url",
        "available",
        "prep_time_mins",
        "sort_order",
        "modifiers_json",
        "availability_window",
        "translations_json",
      ];
      const rows = part.menu.map((m) => [
        m.itemId,
        sanitizeForSheet(m.category),
        sanitizeForSheet(m.name),
        sanitizeForSheet(m.description),
        m.price,
        m.dietType,
        sanitizeForSheet(m.imageUrl),
        m.available,
        m.prepTimeMins,
        m.sortOrder,
        m.modifiers.length > 0 ? JSON.stringify(m.modifiers) : "",
        m.availabilityWindow,
        Object.keys(m.translations).length > 0 ? JSON.stringify(m.translations) : "",
      ]);
      await replaceSheetTabRows({
        sheets,
        spreadsheetId: tenant.sheetId,
        slug: tenant.slug,
        tab: "Menu",
        endCol: "M",
        rows: [header, ...rows],
        prevTotalRows: current.menu.length + 1,
      });
    }

    if (part.tables) {
      const header = ["table_id", "label", "zone", "type", "active", "qr_version"];
      const rows = part.tables.map((t) => [
        t.tableId,
        sanitizeForSheet(t.label),
        sanitizeForSheet(t.zone),
        t.type,
        t.active,
        t.qrVersion,
      ]);
      await replaceSheetTabRows({
        sheets,
        spreadsheetId: tenant.sheetId,
        slug: tenant.slug,
        tab: "Tables",
        endCol: "F",
        rows: [header, ...rows],
        prevTotalRows: current.tables.length + 1,
      });
    }

    if (part.coupons) {
      const header = [
        "code",
        "discount_type",
        "discount_value",
        "min_order_amount",
        "max_discount",
        "expires_at",
        "active",
      ];
      const rows = part.coupons.map((c) => [
        sanitizeForSheet(c.code),
        c.discountType,
        c.discountValue,
        c.minOrderAmount,
        c.maxDiscount,
        c.expiresAt,
        c.active,
      ]);
      await replaceSheetTabRows({
        sheets,
        spreadsheetId: tenant.sheetId,
        slug: tenant.slug,
        tab: "Coupons",
        endCol: "G",
        rows: [header, ...rows],
        prevTotalRows: current.coupons.length + 1,
      });
    }

    if (part.config) {
      const cfg = part.config;
      const rows: (string | number | boolean)[][] = [
        ["key", "value", "description"],
        ["schema_version", cfg.schemaVersion, "Schema migration version"],
        ["restaurant_name", sanitizeForSheet(cfg.restaurantName), "Venue name"],
        ["tagline", sanitizeForSheet(cfg.tagline), "Venue subtitle"],
        ["logo_url", sanitizeForSheet(cfg.logoUrl), "CDN logo URL"],
        ["brand_color", cfg.brandColor, "Primary accent hex"],
        ["gst_number", sanitizeForSheet(cfg.gstNumber), "GSTIN printed on bills"],
        ["default_locale", cfg.defaultLocale, "Default language"],
        ["supported_locales", cfg.supportedLocales.join(","), "Supported languages"],
        ["timezone", cfg.timezone, "IANA timezone"],
        ["currency_symbol", cfg.currencySymbol, "Display currency symbol"],
        ["currency_code", cfg.currencyCode, "ISO currency code"],
        ["tax_percent", cfg.taxPercent, "Tax percentage"],
        ["service_charge_percent", cfg.serviceChargePercent, "Service charge percentage"],
        ["is_open", cfg.isOpen, "Accepting orders"],
        ["opening_hours_json", JSON.stringify(cfg.openingHours), "Opening hours by weekday"],
        ["room_service_enabled", cfg.roomServiceEnabled, "Enable room service"],
        ["group_table_view", cfg.groupTableView, "Show table order summary"],
        ["waiter_cooldown_sec", cfg.waiterCooldownSec, "Waiter call cooldown"],
        ["auto_print_kot", cfg.autoPrintKot, "Auto emit KOT print event"],
        ["staff_pin_hash", cfg.staffPinHash, "Waiter PIN hash"],
        ["kitchen_pin_hash", cfg.kitchenPinHash, "Kitchen PIN hash"],
        ["admin_pin_hash", cfg.adminPinHash, "Admin PIN hash"],
        ["print_agent_token_hash", cfg.printAgentTokenHash, "Print agent bearer token hash"],
        ["qr_secret", cfg.qrSecret, "HMAC secret for table QR URLs"],
        ["payment_mode", cfg.paymentMode, "counter_only | online_only | both"],
        ["pay_before_kitchen", cfg.payBeforeKitchen, "Hold awaiting_payment from kitchen"],
        ["payment_provider", cfg.paymentProvider, "razorpay | stripe | upi_static | none"],
        ["payment_key_id", cfg.paymentKeyId, "Public gateway key ID"],
        ["payment_secret_enc", cfg.paymentSecretEnc, "AES-256-GCM encrypted gateway API secret"],
        ["payment_webhook_secret_enc", cfg.paymentWebhookSecretEnc, "AES-256-GCM encrypted webhook signing secret"],
        ["upi_vpa", sanitizeForSheet(cfg.upiVpa), "Static UPI VPA"],
        ["upi_qr_url", sanitizeForSheet(cfg.upiQrUrl ?? ""), "Merchant UPI QR image URL"],
        ["telegram_chat_id", cfg.telegramChatId, "Primary / fallback Telegram group chat ID"],
        ["telegram_kitchen_chat_id", cfg.telegramKitchenChatId ?? "", "Optional separate Kitchen/Chef group chat ID"],
        ["telegram_waiter_chat_id", cfg.telegramWaiterChatId ?? "", "Optional separate Waiter/Billing group chat ID"],
        ["telegram_enabled", cfg.telegramEnabled, "Enable Telegram alerts"],
      ];
      await replaceSheetTabRows({
        sheets,
        spreadsheetId: tenant.sheetId,
        slug: tenant.slug,
        tab: "Config",
        endCol: "C",
        rows,
        prevTotalRows: rows.length + 5,
      });
      // Re-align Config!B dropdowns after rewriting Config rows in case key count/order shifted
      await syncConfigTabDropdowns(sheets, tenant.sheetId, rows, tenant.slug);
    }

    await store.setJson(`venue:snap:${tenant.slug}`, updated, SNAPSHOT_CACHE_TTL_SEC);
    void saveSnapshotReplica(tenant.slug, updated);
    return updated;
  });
}
