import { getStore } from "@/lib/runtime";
import type { TenantRecord } from "@/lib/domain/schemas";
import { createDemoTenant, DEMO_SLUG, isDemoEnabled } from "@/lib/demo/seed";
import { readLocalTenants, writeLocalTenants } from "./local-store";
import { parseTenantsSheet, sanitizeForSheet } from "./parser";
import { getSheetsClient, isGoogleSheetsConfigured, withBackoff } from "./pool";

const MASTER_CACHE_KEY = "master:tenants";
const MASTER_TTL_SEC = 120;

export async function listTenants(bypassCache = false): Promise<TenantRecord[]> {
  const store = getStore();
  if (!bypassCache) {
    const cached = await store.getJson<TenantRecord[]>(MASTER_CACHE_KEY);
    if (cached) return cached;
  }

  return store.singleFlight("sf:master:tenants", async () => {
    const result: TenantRecord[] = [];

    if (isGoogleSheetsConfigured()) {
      const sheetId = process.env.MASTER_DIRECTORY_SHEET_ID!.trim();
      const sheets = getSheetsClient("sa_01");
      const res = await withBackoff(
        () =>
          sheets.spreadsheets.values.get({
            spreadsheetId: sheetId,
            range: "Tenants!A:J",
          }),
        { operation: "listTenants" },
      );
      result.push(...parseTenantsSheet(res.data.values ?? []));
    }

    // Merge durable local tenants (standalone or hybrid tenants created before Google Sheets setup)
    for (const localT of readLocalTenants()) {
      if (!result.some((t) => t.slug === localT.slug)) {
        result.push(localT);
      }
    }

    if (isDemoEnabled() && !result.some((t) => t.slug === DEMO_SLUG)) {
      const demoOverride = await store.getJson<TenantRecord>(`demo:tenant:${DEMO_SLUG}`);
      result.push(demoOverride ?? createDemoTenant());
    }

    await store.setJson(MASTER_CACHE_KEY, result, MASTER_TTL_SEC);
    return result;
  });
}

export async function resolveTenant(slug: string): Promise<TenantRecord | null> {
  const normalized = slug.trim().toLowerCase();
  const all = await listTenants();
  return all.find((t) => t.slug === normalized) ?? null;
}

export async function invalidateMasterCache(): Promise<void> {
  await getStore().del(MASTER_CACHE_KEY);
}

export async function registerTenant(tenant: TenantRecord): Promise<void> {
  const store = getStore();

  if (isGoogleSheetsConfigured()) {
    const masterId = process.env.MASTER_DIRECTORY_SHEET_ID!.trim();
    const sheets = getSheetsClient("sa_01");
    await withBackoff(
      () =>
        sheets.spreadsheets.values.append({
          spreadsheetId: masterId,
          range: "Tenants!A:J",
          valueInputOption: "USER_ENTERED",
          insertDataOption: "INSERT_ROWS",
          requestBody: {
            values: [
              [
                tenant.slug,
                sanitizeForSheet(tenant.restaurantName),
                tenant.sheetId,
                tenant.plan,
                tenant.status,
                tenant.saPoolKey,
                sanitizeForSheet(tenant.ownerEmail),
                sanitizeForSheet(tenant.ownerPhone),
                tenant.createdAt,
                sanitizeForSheet(tenant.notes),
              ],
            ],
          },
        }),
      { operation: "registerTenant", slug: tenant.slug },
    );

    // Log to Platform_Audit
    await withBackoff(
      () =>
        sheets.spreadsheets.values.append({
          spreadsheetId: masterId,
          range: "Platform_Audit!A:F",
          valueInputOption: "USER_ENTERED",
          insertDataOption: "INSERT_ROWS",
          requestBody: {
            values: [
              [
                `EVT-${Date.now()}`,
                new Date().toISOString(),
                tenant.slug,
                "TENANT_CREATED",
                "vendor_console",
                `Onboarded sheet ${tenant.sheetId} on ${tenant.saPoolKey}`,
              ],
            ],
          },
        }),
      { operation: "auditTenant", slug: tenant.slug },
    );
  } else if (tenant.slug === DEMO_SLUG) {
    await store.setJson(`demo:tenant:${DEMO_SLUG}`, tenant, 86400 * 30);
  } else {
    const existing = readLocalTenants().filter((t) => t.slug !== tenant.slug);
    writeLocalTenants([tenant, ...existing]);
  }

  await invalidateMasterCache();
}

export async function updateTenantRecord(
  slug: string,
  updates: Partial<Pick<TenantRecord, "status" | "plan" | "saPoolKey" | "sheetId">>,
): Promise<TenantRecord | null> {
  const store = getStore();
  const current = await resolveTenant(slug);
  if (!current) return null;

  const updated: TenantRecord = {
    ...current,
    ...(updates.status ? { status: updates.status } : {}),
    ...(updates.plan ? { plan: updates.plan } : {}),
    ...(updates.saPoolKey ? { saPoolKey: updates.saPoolKey } : {}),
    ...(updates.sheetId ? { sheetId: updates.sheetId } : {}),
  };

  if (slug === DEMO_SLUG) {
    await store.setJson(`demo:tenant:${slug}`, updated, 86400 * 30);
    await invalidateMasterCache();
    return updated;
  }

  if (!isGoogleSheetsConfigured()) {
    const existing = readLocalTenants().map((t) => (t.slug === slug ? updated : t));
    writeLocalTenants(existing);
    await invalidateMasterCache();
    return updated;
  }

  const masterId = process.env.MASTER_DIRECTORY_SHEET_ID!.trim();
  const sheets = getSheetsClient("sa_01");
  const res = await withBackoff(
    () =>
      sheets.spreadsheets.values.get({
        spreadsheetId: masterId,
        range: "Tenants!A2:A",
      }),
    { operation: "findTenantRow", slug },
  );

  const rows = res.data.values ?? [];
  let targetRow = -1;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i]?.[0] ?? "").trim().toLowerCase() === slug) {
      targetRow = i + 2;
      break;
    }
  }
  if (targetRow === -1) {
    const localList = readLocalTenants();
    if (localList.some((t) => t.slug === slug)) {
      // Promote pre-Sheets local tenant cleanly into Master_Directory when updating
      await withBackoff(
        () =>
          sheets.spreadsheets.values.append({
            spreadsheetId: masterId,
            range: "Tenants!A:J",
            valueInputOption: "USER_ENTERED",
            insertDataOption: "INSERT_ROWS",
            requestBody: {
              values: [
                [
                  updated.slug,
                  sanitizeForSheet(updated.restaurantName),
                  updated.sheetId,
                  updated.plan,
                  updated.status,
                  updated.saPoolKey,
                  sanitizeForSheet(updated.ownerEmail),
                  sanitizeForSheet(updated.ownerPhone),
                  updated.createdAt,
                  sanitizeForSheet(updated.notes),
                ],
              ],
            },
          }),
        { operation: "promoteLocalTenantToMaster", slug },
      );
      writeLocalTenants(localList.filter((t) => t.slug !== slug));
      await invalidateMasterCache();
      return updated;
    }
    return null;
  }

  await withBackoff(
    () =>
      sheets.spreadsheets.values.update({
        spreadsheetId: masterId,
        range: `Tenants!C${targetRow}:F${targetRow}`,
        valueInputOption: "USER_ENTERED",
        requestBody: {
          values: [[updated.sheetId, updated.plan, updated.status, updated.saPoolKey]],
        },
      }),
    { operation: "updateTenant", slug },
  );

  await invalidateMasterCache();
  return updated;
}
