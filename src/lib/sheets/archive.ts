import type { TenantRecord } from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import { parseOrdersRows, parseWaiterCallsRows } from "./parser";
import { getSheetsClient, isGoogleSheetsConfigured, withBackoff } from "./pool";
import { getWriteQueue } from "./write-queue";

async function ensureTabExists(
  spreadsheetId: string,
  saPoolKey: string,
  title: string,
  headers: string[],
): Promise<void> {
  const sheets = getSheetsClient(saPoolKey);
  const meta = await withBackoff(
    () => sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" }),
    { operation: "getSpreadsheetMeta" },
  );

  const exists = meta.data.sheets?.some((s) => s.properties?.title === title);
  if (exists) return;

  await withBackoff(
    () =>
      sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests: [{ addSheet: { properties: { title } } }] },
      }),
    { operation: "createArchiveTab" },
  );

  await withBackoff(
    () =>
      sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${title}!A1`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [headers] },
      }),
    { operation: "writeArchiveHeaders" },
  );
}

export async function archiveOldVenueRecords(
  tenant: TenantRecord,
  daysOld = 30,
): Promise<{ archivedOrders: number; archivedCalls: number }> {
  if (!isGoogleSheetsConfigured() || tenant.sheetId.startsWith("demo-")) {
    return { archivedOrders: 0, archivedCalls: 0 };
  }

  const store = getStore();
  const wq = getWriteQueue();
  const cutoffMs = Date.now() - daysOld * 86400 * 1000;
  const now = new Date();
  const ym = `${now.getUTCFullYear()}_${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  const archivedOrders = await store.withLock(`orders:${tenant.slug}`, 45_000, async () => {
    await wq.waitForSheetIdle(tenant.sheetId);
    const sheets = getSheetsClient(tenant.saPoolKey);
    const [ordersRes, metaRes] = await Promise.all([
      withBackoff(
        () => sheets.spreadsheets.values.get({ spreadsheetId: tenant.sheetId, range: "Orders!A:W" }),
        { operation: "archiveReadOrders", slug: tenant.slug },
      ),
      withBackoff(
        () => sheets.spreadsheets.get({ spreadsheetId: tenant.sheetId, fields: "sheets.properties" }),
        { operation: "archiveReadOrdersMeta", slug: tenant.slug },
      ),
    ]);

    const rawOrders = ordersRes.data.values ?? [];
    const parsedOrders = parseOrdersRows(rawOrders);
    const ordersToArchive = parsedOrders.filter((o) => {
      const terminal = o.status === "served" || o.status === "cancelled";
      const ts = Date.parse(o.createdAt);
      return terminal && !Number.isNaN(ts) && ts < cutoffMs;
    });

    const sheetProps = metaRes.data.sheets?.map((s) => s.properties) ?? [];
    const ordersSheetId = sheetProps.find((p) => p?.title === "Orders")?.sheetId;
    if (ordersToArchive.length === 0 || ordersSheetId === undefined) return 0;

    const archiveTab = `Orders_${ym}`;
    await ensureTabExists(
      tenant.sheetId,
      tenant.saPoolKey,
      archiveTab,
      (rawOrders[0] ?? []).map(String),
    );
    const rowsToMove = ordersToArchive
      .map((o) => rawOrders[(o.rowNumber ?? 2) - 1])
      .filter((r): r is unknown[] => Boolean(r));

    await withBackoff(
      () =>
        sheets.spreadsheets.values.append({
          spreadsheetId: tenant.sheetId,
          range: `${archiveTab}!A:W`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: rowsToMove },
        }),
      { operation: "archiveAppendOrders", slug: tenant.slug },
    );

    const deleteRequests = ordersToArchive
      .map((o) => o.rowNumber!)
      .sort((a, b) => b - a)
      .map((rowNum) => ({
        deleteDimension: {
          range: {
            sheetId: ordersSheetId,
            dimension: "ROWS",
            startIndex: rowNum - 1,
            endIndex: rowNum,
          },
        },
      }));

    await withBackoff(
      () =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: tenant.sheetId,
          requestBody: { requests: deleteRequests },
        }),
      { operation: "archiveDeleteOrders", slug: tenant.slug },
    );

    // Row indices shift for all remaining Orders rows: invalidate row hints & active cache
    await wq.invalidateRowHints(
      tenant.slug,
      "Orders",
      parsedOrders.map((o) => o.orderId),
    );
    await store.del(`active:orders:${tenant.slug}`);
    return ordersToArchive.length;
  });

  const archivedCalls = await store.withLock(`calls:${tenant.slug}`, 45_000, async () => {
    await wq.waitForSheetIdle(tenant.sheetId);
    const sheets = getSheetsClient(tenant.saPoolKey);
    const [callsRes, metaRes] = await Promise.all([
      withBackoff(
        () =>
          sheets.spreadsheets.values.get({
            spreadsheetId: tenant.sheetId,
            range: "Waiter_Calls!A:I",
          }),
        { operation: "archiveReadCalls", slug: tenant.slug },
      ),
      withBackoff(
        () => sheets.spreadsheets.get({ spreadsheetId: tenant.sheetId, fields: "sheets.properties" }),
        { operation: "archiveReadCallsMeta", slug: tenant.slug },
      ),
    ]);

    const rawCalls = callsRes.data.values ?? [];
    const parsedCalls = parseWaiterCallsRows(rawCalls);
    const callsToArchive = parsedCalls.filter((c) => {
      const ts = Date.parse(c.createdAt);
      return c.status === "resolved" && !Number.isNaN(ts) && ts < cutoffMs;
    });

    const sheetProps = metaRes.data.sheets?.map((s) => s.properties) ?? [];
    const callsSheetId = sheetProps.find((p) => p?.title === "Waiter_Calls")?.sheetId;
    if (callsToArchive.length === 0 || callsSheetId === undefined) return 0;

    const archiveTab = `Waiter_Calls_${ym}`;
    await ensureTabExists(
      tenant.sheetId,
      tenant.saPoolKey,
      archiveTab,
      (rawCalls[0] ?? []).map(String),
    );
    const rowsToMove = callsToArchive
      .map((c) => rawCalls[(c.rowNumber ?? 2) - 1])
      .filter((r): r is unknown[] => Boolean(r));

    await withBackoff(
      () =>
        sheets.spreadsheets.values.append({
          spreadsheetId: tenant.sheetId,
          range: `${archiveTab}!A:I`,
          valueInputOption: "USER_ENTERED",
          requestBody: { values: rowsToMove },
        }),
      { operation: "archiveAppendCalls", slug: tenant.slug },
    );

    const deleteRequests = callsToArchive
      .map((c) => c.rowNumber!)
      .sort((a, b) => b - a)
      .map((rowNum) => ({
        deleteDimension: {
          range: {
            sheetId: callsSheetId,
            dimension: "ROWS",
            startIndex: rowNum - 1,
            endIndex: rowNum,
          },
        },
      }));

    await withBackoff(
      () =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: tenant.sheetId,
          requestBody: { requests: deleteRequests },
        }),
      { operation: "archiveDeleteCalls", slug: tenant.slug },
    );

    await wq.invalidateRowHints(
      tenant.slug,
      "Waiter_Calls",
      parsedCalls.map((c) => c.callId),
    );
    await store.del(`active:calls:${tenant.slug}`);
    return callsToArchive.length;
  });

  return { archivedOrders, archivedCalls };
}
