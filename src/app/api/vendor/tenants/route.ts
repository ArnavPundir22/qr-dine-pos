import { NextResponse, type NextRequest } from "next/server";
import { currencySymbolForCode } from "@/lib/domain/defaults";
import { TenantCreateSchema, TenantPatchSchema, type TenantRecord } from "@/lib/domain/schemas";
import { apiError, getPublicOrigin } from "@/lib/http";
import { runMigrationsForTenant } from "@/lib/migrations/runner";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { signTableQr } from "@/lib/security/qr-hmac";
import { listDlqJobs } from "@/lib/sheets/dlq";
import { readLocalVenueSnapshot } from "@/lib/sheets/local-store";
import { isGoogleSheetsConfigured } from "@/lib/sheets/pool";
import {
  listTenants,
  registerTenant,
  resolveTenant,
  updateTenantRecord,
} from "@/lib/sheets/tenant-resolver";
import {
  getVenueSnapshot,
  isSheetBackedTenant,
  saveVenueTabUpdate,
} from "@/lib/sheets/venue-service";

export async function GET(req: NextRequest) {
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  const [tenants, allDlq] = await Promise.all([listTenants(true), listDlqJobs()]);
  const dlqBySlug = new Map<string, number>();
  for (const job of allDlq) {
    dlqBySlug.set(job.slug, (dlqBySlug.get(job.slug) ?? 0) + 1);
  }

  const origin = getPublicOrigin(req);
  const enriched = await Promise.all(
    tenants.map(async (t) => {
      let sampleQrUrl = "";
      try {
        const snap = await getVenueSnapshot(t.slug);
        const firstTable = snap?.tables.find((tb) => tb.active);
        if (snap && firstTable) {
          const sig = signTableQr(snap.config.qrSecret, t.slug, firstTable.tableId, firstTable.qrVersion);
          sampleQrUrl = `${origin}/r/${t.slug}/t/${encodeURIComponent(firstTable.tableId)}?sig=${sig}`;
        }
      } catch {
        // Skip preview on inaccessible sheet
      }
      return {
        ...t,
        dlqCount: dlqBySlug.get(t.slug) ?? 0,
        sampleQrUrl,
      };
    }),
  );

  return NextResponse.json({ tenants: enriched });
}

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = TenantCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid tenant registration.", {
      details: parsed.error.flatten(),
    });
  }

  if (await resolveTenant(parsed.data.slug)) {
    return apiError(409, "TENANT_EXISTS", `Slug "${parsed.data.slug}" is already registered.`);
  }

  const tenant: TenantRecord = {
    slug: parsed.data.slug,
    restaurantName: parsed.data.restaurantName,
    sheetId: parsed.data.sheetId,
    plan: parsed.data.plan,
    status: "active",
    saPoolKey: parsed.data.saPoolKey,
    ownerEmail: parsed.data.ownerEmail,
    ownerPhone: parsed.data.ownerPhone,
    createdAt: new Date().toISOString(),
    notes: parsed.data.notes,
  };

  if (tenant.sheetId !== "local" && !isGoogleSheetsConfigured()) {
    return apiError(
      400,
      "SHEETS_NOT_CONFIGURED",
      "Google Service Account environment variables are not configured. Use sheetId='local' or configure GOOGLE_SA_POOL_JSON.",
    );
  }

  await registerTenant(tenant);
  const migResult = await runMigrationsForTenant(tenant, {
    restaurantName: parsed.data.restaurantName,
    currencyCode: parsed.data.currencyCode,
    currencySymbol: parsed.data.currencySymbol || currencySymbolForCode(parsed.data.currencyCode),
    timezone: parsed.data.timezone,
    taxPercent: parsed.data.taxPercent,
    adminPin: parsed.data.adminPin,
    staffPin: parsed.data.staffPin,
    kitchenPin: parsed.data.kitchenPin,
    tableCount: parsed.data.tableCount,
    roomCount: parsed.data.roomCount,
    includeSampleMenu: parsed.data.includeSampleMenu,
  });

  return NextResponse.json({ ok: true, tenant, migration: migResult }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = TenantPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid tenant update.");
  }

  const prevTenant = await resolveTenant(parsed.data.slug);
  const updated = await updateTenantRecord(parsed.data.slug, parsed.data);
  if (!updated) return apiError(404, "TENANT_NOT_FOUND", "Tenant not found.");

  // If upgrading a tenant from local storage to a real Google Sheet, initialize tabs & push local menu/config/tables
  if (
    prevTenant &&
    prevTenant.sheetId !== updated.sheetId &&
    isSheetBackedTenant(updated)
  ) {
    await runMigrationsForTenant(updated);
    const localSnap = readLocalVenueSnapshot(updated.slug);
    if (localSnap) {
      await saveVenueTabUpdate(updated, {
        config: localSnap.config,
        tables: localSnap.tables,
        menu: localSnap.menu,
        coupons: localSnap.coupons,
      });
    }
  }

  return NextResponse.json({ ok: true, tenant: updated });
}
