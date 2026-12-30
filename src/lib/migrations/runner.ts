import { createInitialVenueSnapshot, type OnboardingSeedOptions } from "@/lib/domain/defaults";
import type { TenantRecord } from "@/lib/domain/schemas";
import { readLocalVenueSnapshot, writeLocalVenueSnapshot } from "@/lib/sheets/local-store";
import { parseConfigRows } from "@/lib/sheets/parser";
import { getSheetsClient, isGoogleSheetsConfigured, withBackoff } from "@/lib/sheets/pool";
import { migration001InitialSchema, type Migration } from "./001_initial_schema";

export const MIGRATIONS: Migration[] = [migration001InitialSchema];

export async function runMigrationsForTenant(
  tenant: TenantRecord,
  seed?: OnboardingSeedOptions,
): Promise<{
  slug: string;
  applied: string[];
  currentVersion: string;
}> {
  if (tenant.sheetId.startsWith("demo-")) {
    return { slug: tenant.slug, applied: [], currentVersion: "001" };
  }

  if (!isGoogleSheetsConfigured() || tenant.sheetId === "local") {
    const existing = readLocalVenueSnapshot(tenant.slug);
    if (!existing) {
      writeLocalVenueSnapshot(tenant.slug, createInitialVenueSnapshot(tenant, seed));
      return { slug: tenant.slug, applied: ["001"], currentVersion: "001" };
    }
    return { slug: tenant.slug, applied: [], currentVersion: existing.config.schemaVersion || "001" };
  }

  const sheets = getSheetsClient(tenant.saPoolKey);
  let currentVersion = "000";
  let timezone = seed?.timezone || "Asia/Kolkata";
  let schemaRowIndex = -1;

  try {
    const configRes = await withBackoff(
      () =>
        sheets.spreadsheets.values.get({
          spreadsheetId: tenant.sheetId,
          range: "Config!A:B",
        }),
      { operation: "migReadConfig", slug: tenant.slug },
    );
    const rows = configRes.data.values ?? [];
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i]?.[0] ?? "").trim().toLowerCase() === "schema_version") {
        schemaRowIndex = i + 1;
        currentVersion = String(rows[i]?.[1] ?? "000").trim() || "000";
      }
    }
    const cfg = parseConfigRows(rows);
    timezone = seed?.timezone || cfg.timezone || "Asia/Kolkata";
  } catch {
    // Fresh blank sheet may lack Config tab yet
  }

  const applied: string[] = [];
  for (const mig of MIGRATIONS) {
    if (Number(mig.version) <= Number(currentVersion)) continue;
    await mig.up({
      sheets,
      spreadsheetId: tenant.sheetId,
      slug: tenant.slug,
      timezone,
      tenant,
      seed,
    });
    currentVersion = mig.version;
    applied.push(mig.version);

    if (schemaRowIndex > 0) {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.update({
            spreadsheetId: tenant.sheetId,
            range: `Config!B${schemaRowIndex}`,
            valueInputOption: "USER_ENTERED",
            requestBody: { values: [[currentVersion]] },
          }),
        { operation: "migUpdateVersion", slug: tenant.slug },
      );
    } else {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.append({
            spreadsheetId: tenant.sheetId,
            range: "Config!A:C",
            valueInputOption: "USER_ENTERED",
            requestBody: {
              values: [["schema_version", currentVersion, "Managed by migration runner"]],
            },
          }),
        { operation: "migAppendVersion", slug: tenant.slug },
      );
    }
  }

  return { slug: tenant.slug, applied, currentVersion };
}
