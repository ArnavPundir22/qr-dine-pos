import { google, type sheets_v4 } from "googleapis";
import { notifyOpsAlert } from "@/lib/runtime/ops-alert";
import { applyMasterSheetDropdowns } from "./dropdowns";

interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
}

const clients = new Map<string, sheets_v4.Sheets>();
let lastPermissionErrorAt = 0;
let lastSheetsErrorMessage = "";

export function parseServiceAccountPool(): Record<string, ServiceAccountCreds> {
  const raw = process.env.GOOGLE_SA_POOL_JSON?.trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, ServiceAccountCreds>;
  } catch {
    return {};
  }
}

export function isGoogleSheetsConfigured(): boolean {
  const pool = parseServiceAccountPool();
  return Boolean(process.env.MASTER_DIRECTORY_SHEET_ID?.trim()) && Object.keys(pool).length > 0;
}

export function listServiceAccountEmails(): { poolKey: string; email: string }[] {
  const pool = parseServiceAccountPool();
  return Object.entries(pool).map(([poolKey, creds]) => ({
    poolKey,
    email: creds.client_email,
  }));
}

export async function initializeMasterDirectorySheet(
  targetSpreadsheetId?: string,
  saPoolKey = "sa_01",
): Promise<{
  spreadsheetTitle: string;
  tabsCreated: string[];
}> {
  const masterId = targetSpreadsheetId?.trim() || process.env.MASTER_DIRECTORY_SHEET_ID?.trim() || "";
  if (Object.keys(parseServiceAccountPool()).length === 0 || !masterId) {
    throw new Error("Google Service Account pool and MASTER_DIRECTORY_SHEET_ID must be set.");
  }
  const sheets = getSheetsClient(saPoolKey);
  const meta = await withBackoff(
    () => sheets.spreadsheets.get({ spreadsheetId: masterId, fields: "properties.title,sheets.properties.title" }),
    { operation: "initMasterMeta" },
  );
  const existing = new Set(
    meta.data.sheets?.map((s) => s.properties?.title).filter(Boolean) as string[],
  );

  const needed: Record<string, string[]> = {
    Tenants: [
      "slug",
      "restaurant_name",
      "sheet_id",
      "plan",
      "status",
      "sa_pool_key",
      "owner_email",
      "owner_phone",
      "created_at",
      "notes",
    ],
    Platform_Audit: ["event_id", "timestamp", "slug", "action", "actor", "details"],
  };

  const tabsCreated: string[] = [];
  const requests: sheets_v4.Schema$Request[] = [];
  for (const tab of Object.keys(needed)) {
    if (!existing.has(tab)) {
      requests.push({ addSheet: { properties: { title: tab } } });
      tabsCreated.push(tab);
    }
  }
  if (requests.length > 0) {
    await withBackoff(
      () => sheets.spreadsheets.batchUpdate({ spreadsheetId: masterId, requestBody: { requests } }),
      { operation: "initMasterTabs" },
    );
  }

  const headerCheck = await withBackoff(
    () => sheets.spreadsheets.values.batchGet({ spreadsheetId: masterId, ranges: ["Tenants!1:1", "Platform_Audit!1:1"] }),
    { operation: "initMasterCheckHeaders" },
  );
  const updates: sheets_v4.Schema$ValueRange[] = [];
  (["Tenants", "Platform_Audit"] as const).forEach((tab, idx) => {
    const row1 = headerCheck.data.valueRanges?.[idx]?.values?.[0];
    if (!row1 || row1.length === 0) {
      updates.push({ range: `${tab}!A1`, values: [needed[tab]!] });
    }
  });
  if (updates.length > 0) {
    await withBackoff(
      () =>
        sheets.spreadsheets.values.batchUpdate({
          spreadsheetId: masterId,
          requestBody: { valueInputOption: "USER_ENTERED", data: updates },
        }),
      { operation: "initMasterHeaders" },
    );
  }

  await applyMasterSheetDropdowns(sheets, masterId);

  return {
    spreadsheetTitle: meta.data.properties?.title || masterId,
    tabsCreated,
  };
}

export async function verifySheetConnection(
  spreadsheetId: string,
  saPoolKey = "sa_01",
): Promise<{ title: string; tabs: string[] }> {
  const sheets = getSheetsClient(saPoolKey);
  const meta = await withBackoff(
    () =>
      sheets.spreadsheets.get({
        spreadsheetId,
        fields: "properties.title,sheets.properties.title",
      }),
    { operation: "verifySheetConnection", recordReadinessError: false },
  );
  return {
    title: meta.data.properties?.title || spreadsheetId,
    tabs: (meta.data.sheets?.map((s) => s.properties?.title).filter(Boolean) as string[]) ?? [],
  };
}

export function getSheetsHealthStatus(): { ok: boolean; lastError: string } {
  const recentPermError = lastPermissionErrorAt > 0 && Date.now() - lastPermissionErrorAt < 120_000;
  return { ok: !recentPermError, lastError: lastSheetsErrorMessage };
}

export function getSheetsClient(saPoolKey = "sa_01"): sheets_v4.Sheets {
  const existing = clients.get(saPoolKey);
  if (existing) return existing;

  const pool = parseServiceAccountPool();
  const creds = pool[saPoolKey] ?? Object.values(pool)[0];
  if (!creds?.client_email || !creds?.private_key) {
    throw new Error(`Missing Google Service Account credentials for pool key "${saPoolKey}"`);
  }

  const auth = new google.auth.JWT({
    email: creds.client_email,
    key: creds.private_key.replace(/\\n/g, "\n"),
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  const sheets = google.sheets({ version: "v4", auth });
  clients.set(saPoolKey, sheets);
  return sheets;
}

function isRetryableGoogleError(err: unknown): boolean {
  const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
  if (status === 429 || status === 500 || status === 502 || status === 503) return true;
  const msg = String((err as Error)?.message ?? "").toLowerCase();
  return msg.includes("econnreset") || msg.includes("etimedout") || msg.includes("quota");
}

function isPermissionOrNotFoundError(err: unknown): boolean {
  const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
  return status === 403 || status === 404;
}

export async function withBackoff<T>(
  fn: () => Promise<T>,
  context: { operation: string; slug?: string; recordReadinessError?: boolean },
  maxAttempts = 4,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (isPermissionOrNotFoundError(err)) {
        if (context.recordReadinessError !== false) {
          lastPermissionErrorAt = Date.now();
          lastSheetsErrorMessage = (err as Error)?.message ?? "Google Sheet access denied";
          void notifyOpsAlert("Google Sheet Permission/Missing Error", {
            ...context,
            error: lastSheetsErrorMessage,
          });
        }
        throw err;
      }

      if (!isRetryableGoogleError(err) || attempt === maxAttempts) {
        throw err;
      }

      const baseMs = Math.pow(2, attempt - 1) * 1000; // 1s, 2s, 4s
      const jitterMs = Math.floor(Math.random() * 350);
      await new Promise((r) => setTimeout(r, baseMs + jitterMs));
    }
  }
  throw lastErr;
}
