import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { isWithinAvailabilityWindow } from "@/lib/domain/pricing";
import { apiError } from "@/lib/http";
import { verifyTableQr } from "@/lib/security/qr-hmac";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`boot:${slug}:${ip}`, 60, 120);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many requests. Please slow down.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");
  if (tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "Ordering is temporarily unavailable for this venue.");
  }

  const snapshot = await getVenueSnapshot(slug);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue configuration unavailable.");

  const tableId = req.nextUrl.searchParams.get("tableId")?.trim() ?? "";
  const sig = req.nextUrl.searchParams.get("sig")?.trim() ?? "";
  const requestedLocale =
    req.nextUrl.searchParams.get("locale")?.trim() || snapshot.config.defaultLocale;

  const table = snapshot.tables.find((t) => t.tableId === tableId);
  if (!table || !table.active) {
    return apiError(404, "TABLE_INACTIVE", "This table or room QR is currently inactive.");
  }

  if (!verifyTableQr(snapshot.config.qrSecret, tenant.slug, table.tableId, table.qrVersion, sig)) {
    return apiError(403, "INVALID_QR_SIG", "Invalid or rotated QR code. Please scan the table card again.");
  }

  if (table.type === "room" && !snapshot.config.roomServiceEnabled) {
    return apiError(403, "ROOM_SERVICE_DISABLED", "In-room ordering is currently paused.");
  }

  const localizedMenu = snapshot.menu.map((item) => {
    const tr = item.translations[requestedLocale];
    const windowActive = isWithinAvailabilityWindow(
      item.availabilityWindow,
      snapshot.config.timezone,
    );
    return {
      itemId: item.itemId,
      category: tr?.category || item.category,
      name: tr?.name || item.name,
      description: tr?.description || item.description,
      price: item.price,
      dietType: item.dietType,
      imageUrl: item.imageUrl,
      available: item.available && windowActive,
      unavailableReason: !item.available
        ? "Sold out"
        : !windowActive
          ? `Available ${item.availabilityWindow}`
          : "",
      prepTimeMins: item.prepTimeMins,
      sortOrder: item.sortOrder,
      modifiers: item.modifiers,
    };
  });

  const payload = {
    venue: {
      slug: tenant.slug,
      name: snapshot.config.restaurantName,
      tagline: snapshot.config.tagline,
      logoUrl: snapshot.config.logoUrl,
      brandColor: snapshot.config.brandColor,
      currencySymbol: snapshot.config.currencySymbol,
      currencyCode: snapshot.config.currencyCode,
      taxPercent: snapshot.config.taxPercent,
      serviceChargePercent: snapshot.config.serviceChargePercent,
      isOpen: snapshot.config.isOpen,
      waiterCooldownSec: snapshot.config.waiterCooldownSec,
      paymentMode: snapshot.config.paymentMode,
      payBeforeKitchen: snapshot.config.payBeforeKitchen,
      paymentProvider: snapshot.config.paymentProvider,
      paymentKeyId: snapshot.config.paymentKeyId,
      upiVpa: snapshot.config.upiVpa,
      upiQrUrl: snapshot.config.upiQrUrl ?? "",
      groupTableView: false,
      defaultLocale: snapshot.config.defaultLocale,
      supportedLocales: snapshot.config.supportedLocales,
      activeLocale: requestedLocale,
    },
    table: {
      tableId: table.tableId,
      label: table.label,
      zone: table.zone,
      type: table.type,
    },
    menu: localizedMenu,
    couponsCount: snapshot.coupons.filter((c) => c.active).length,
  };

  const etag = `"${crypto.createHash("sha1").update(JSON.stringify(payload)).digest("hex")}"`;
  if (req.headers.get("if-none-match") === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "private, max-age=30, stale-while-revalidate=60",
      },
    });
  }

  return NextResponse.json(payload, {
    headers: {
      ETag: etag,
      "Cache-Control": "private, max-age=30, stale-while-revalidate=60",
    },
  });
}
