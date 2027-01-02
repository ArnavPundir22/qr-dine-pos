import { NextResponse, type NextRequest } from "next/server";
import { currencySymbolForCode } from "@/lib/domain/defaults";
import { TenantCreateSchema, TenantPatchSchema, type TenantRecord } from "@/lib/domain/schemas";
import { apiError, getPublicOrigin } from "@/lib/http";
import { runMigrationsForTenant } from "@/lib/migrations/runner";
import { getStore } from "@/lib/runtime";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { signTableQr } from "@/lib/security/qr-hmac";
import { listDlqJobs } from "@/lib/sheets/dlq";
import { readLocalActiveState, readLocalVenueSnapshot } from "@/lib/sheets/local-store";
import { sanitizeForSheet } from "@/lib/sheets/parser";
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
import { getWriteQueue } from "@/lib/sheets/write-queue";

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

  let migResult: Awaited<ReturnType<typeof runMigrationsForTenant>>;
  try {
    migResult = await runMigrationsForTenant(tenant, {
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
  } catch (err) {
    return apiError(
      400,
      "SHEET_SETUP_FAILED",
      `Failed to initialize Google Sheet (${(err as Error).message}). Verify Service Account access and try again.`,
    );
  }
  await registerTenant(tenant);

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

  // If upgrading a tenant from local storage to a real Google Sheet, initialize tabs & migrate config + active records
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

    const localActive = readLocalActiveState(updated.slug);
    const wq = getWriteQueue();
    if (localActive.orders.length > 0) {
      await wq.enqueueAppend({
        slug: updated.slug,
        sheetId: updated.sheetId,
        saPoolKey: updated.saPoolKey,
        tab: "Orders",
        payload: {
          tabRange: "Orders!A:W",
          values: [...localActive.orders].reverse().map((o) => [
            o.orderId,
            o.createdAt,
            o.localDate,
            o.tableId,
            sanitizeForSheet(o.tableLabel),
            sanitizeForSheet(o.customerName),
            sanitizeForSheet(o.customerPhone),
            JSON.stringify(o.items),
            sanitizeForSheet(o.itemsSummary),
            o.subtotal,
            o.discountAmount,
            sanitizeForSheet(o.couponCode),
            o.tax,
            o.serviceCharge,
            o.total,
            sanitizeForSheet(o.orderNote),
            o.status,
            o.paymentStatus,
            o.paymentMethod,
            sanitizeForSheet(o.paymentTxnId),
            o.updatedAt,
            o.kotPrinted,
            o.idempotencyKey,
          ]),
        },
      });
    }
    if (localActive.calls.length > 0) {
      await wq.enqueueAppend({
        slug: updated.slug,
        sheetId: updated.sheetId,
        saPoolKey: updated.saPoolKey,
        tab: "Waiter_Calls",
        payload: {
          tabRange: "Waiter_Calls!A:I",
          values: [...localActive.calls].reverse().map((c) => [
            c.callId,
            c.createdAt,
            c.tableId,
            sanitizeForSheet(c.tableLabel),
            c.requestType,
            sanitizeForSheet(c.note),
            c.status,
            sanitizeForSheet(c.handledBy),
            c.resolvedAt,
          ]),
        },
      });
    }
    if (localActive.feedback.length > 0) {
      await wq.enqueueAppend({
        slug: updated.slug,
        sheetId: updated.sheetId,
        saPoolKey: updated.saPoolKey,
        payload: {
          tabRange: "Feedback!A:F",
          values: [...localActive.feedback].reverse().map((f) => [
            f.feedbackId,
            f.createdAt,
            f.orderId,
            f.tableId,
            f.rating,
            sanitizeForSheet(f.comment),
          ]),
        },
      });
    }

    const store = getStore();
    await Promise.all([
      store.del(`active:orders:${updated.slug}`),
      store.del(`active:calls:${updated.slug}`),
      store.del(`active:feedback:${updated.slug}`),
      store.del(`venue:booted:${updated.slug}`),
    ]);
  }

  return NextResponse.json({ ok: true, tenant: updated });
}
