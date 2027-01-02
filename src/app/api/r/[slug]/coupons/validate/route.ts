import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { fromMinor, toMinor } from "@/lib/domain/pricing";
import { apiError } from "@/lib/http";
import { verifyTableQr } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

const CouponValidateSchema = z.object({
  tableId: z.string().trim().min(1).max(16),
  sig: z.string().trim().min(16).max(128),
  couponCode: z.string().trim().min(1).max(32),
  subtotal: z.number().nonnegative().finite(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = CouponValidateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Enter a valid coupon code.");
  }

  const tenant = await resolveTenant(slug);
  const snapshot = await getVenueSnapshot(slug);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");
  if (tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "Ordering is temporarily unavailable for this venue.");
  }

  const table = snapshot.tables.find((t) => t.tableId === parsed.data.tableId && t.active);
  if (!table || !verifyTableQr(snapshot.config.qrSecret, slug, table.tableId, table.qrVersion, parsed.data.sig)) {
    return apiError(403, "INVALID_QR_SIG", "Invalid table QR.");
  }
  if (table.type === "room" && !snapshot.config.roomServiceEnabled) {
    return apiError(403, "ROOM_SERVICE_DISABLED", "In-room ordering is currently paused.");
  }

  const cleanCode = parsed.data.couponCode.toUpperCase();
  const coupon = snapshot.coupons.find((c) => c.code === cleanCode && c.active);
  if (!coupon) {
    return apiError(400, "COUPON_INVALID", `Promo code "${cleanCode}" is not valid or inactive.`);
  }
  if (coupon.expiresAt && Date.now() > Date.parse(coupon.expiresAt)) {
    return apiError(400, "COUPON_INVALID", `Promo code "${cleanCode}" has expired.`);
  }

  const subtotalMinor = toMinor(parsed.data.subtotal);
  if (subtotalMinor < toMinor(coupon.minOrderAmount)) {
    return apiError(
      400,
      "COUPON_INVALID",
      `Minimum order of ${snapshot.config.currencySymbol}${coupon.minOrderAmount} required for "${cleanCode}".`,
    );
  }

  let discountMinor = 0;
  if (coupon.discountType === "flat") {
    discountMinor = Math.min(subtotalMinor, toMinor(coupon.discountValue));
  } else {
    discountMinor = Math.round((subtotalMinor * coupon.discountValue) / 100);
    if (coupon.maxDiscount > 0) {
      discountMinor = Math.min(discountMinor, toMinor(coupon.maxDiscount));
    }
    discountMinor = Math.min(subtotalMinor, discountMinor);
  }

  return NextResponse.json({
    ok: true,
    code: coupon.code,
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    discountAmount: fromMinor(discountMinor),
  });
}
