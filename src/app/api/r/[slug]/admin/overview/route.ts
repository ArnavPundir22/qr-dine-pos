import { NextResponse, type NextRequest } from "next/server";
import { apiError, getPublicOrigin } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { signTableQr } from "@/lib/security/qr-hmac";
import { listDlqJobs } from "@/lib/sheets/dlq";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import {
  getActiveOrdersAndCalls,
  getVenueSnapshot,
  listFeedbackRecords,
} from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const [snapshot, activeData, feedback, dlqJobs] = await Promise.all([
    getVenueSnapshot(slug),
    getActiveOrdersAndCalls(tenant),
    listFeedbackRecords(tenant),
    listDlqJobs(slug),
  ]);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const origin = getPublicOrigin(req);
  const tablesWithQr = snapshot.tables.map((t) => {
    const sig = signTableQr(snapshot.config.qrSecret, tenant.slug, t.tableId, t.qrVersion);
    return {
      ...t,
      sig,
      qrUrl: `${origin}/r/${tenant.slug}/t/${encodeURIComponent(t.tableId)}?sig=${sig}`,
    };
  });

  return NextResponse.json({
    venue: {
      slug: tenant.slug,
      sheetId: tenant.sheetId,
      plan: tenant.plan,
      status: tenant.status,
      restaurantName: snapshot.config.restaurantName,
      tagline: snapshot.config.tagline,
      logoUrl: snapshot.config.logoUrl,
      brandColor: snapshot.config.brandColor,
      gstNumber: snapshot.config.gstNumber,
      currencySymbol: snapshot.config.currencySymbol,
      currencyCode: snapshot.config.currencyCode,
      taxPercent: snapshot.config.taxPercent,
      serviceChargePercent: snapshot.config.serviceChargePercent,
      isOpen: snapshot.config.isOpen,
      roomServiceEnabled: snapshot.config.roomServiceEnabled,
      groupTableView: snapshot.config.groupTableView,
      waiterCooldownSec: snapshot.config.waiterCooldownSec,
      autoPrintKot: snapshot.config.autoPrintKot,
      paymentMode: snapshot.config.paymentMode,
      payBeforeKitchen: snapshot.config.payBeforeKitchen,
      paymentProvider: snapshot.config.paymentProvider,
      paymentKeyId: snapshot.config.paymentKeyId,
      hasPaymentSecret: Boolean(snapshot.config.paymentSecretEnc),
      hasPaymentWebhookSecret: Boolean(snapshot.config.paymentWebhookSecretEnc),
      upiVpa: snapshot.config.upiVpa,
      upiQrUrl: snapshot.config.upiQrUrl ?? "",
      telegramChatId: snapshot.config.telegramChatId,
      telegramKitchenChatId: snapshot.config.telegramKitchenChatId ?? "",
      telegramWaiterChatId: snapshot.config.telegramWaiterChatId ?? "",
      telegramEnabled: snapshot.config.telegramEnabled,
      supportedLocales: snapshot.config.supportedLocales,
      timezone: snapshot.config.timezone,
    },
    tables: tablesWithQr,
    menu: snapshot.menu,
    coupons: snapshot.coupons,
    warnings: snapshot.warnings,
    orders: activeData.orders,
    calls: activeData.calls,
    feedback,
    dlqCount: dlqJobs.length,
    loadedAt: snapshot.loadedAt,
    fromFallbackSnapshot: Boolean(snapshot.fromFallbackSnapshot),
  });
}
