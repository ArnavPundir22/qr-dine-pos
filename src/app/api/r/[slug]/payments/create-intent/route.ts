import { NextResponse, type NextRequest } from "next/server";
import { PaymentIntentCreateSchema } from "@/lib/domain/schemas";
import { apiError, getPublicOrigin } from "@/lib/http";
import { createUnifiedPaymentIntent } from "@/lib/payments/adapter";
import { getStore } from "@/lib/runtime";
import { verifyTrackerToken } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getOrderById, getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const idemKey = req.headers.get("idempotency-key")?.trim();
  if (!idemKey || idemKey.length < 8) {
    return apiError(400, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON body.");
  }

  const parsed = PaymentIntentCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid payment request.", {
      details: parsed.error.flatten(),
    });
  }

  const { orderId, trackerToken, provider, returnUrl } = parsed.data;
  if (!verifyTrackerToken(orderId, slug, trackerToken)) {
    return apiError(403, "INVALID_TRACKER_TOKEN", "Invalid tracker token.");
  }

  const store = getStore();
  const fullIdem = `payintent:${slug}:${orderId}:${idemKey}`;
  const cached = await store.getIdempotent<Record<string, unknown>>(fullIdem);
  if (cached) return NextResponse.json(cached);

  const tenant = await resolveTenant(slug);
  if (!tenant || tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "Venue unavailable.");
  }

  const [snapshot, order] = await Promise.all([
    getVenueSnapshot(slug),
    getOrderById(tenant, orderId),
  ]);
  if (!snapshot || !order) {
    return apiError(404, "ORDER_NOT_FOUND", "Order not found.");
  }
  if (order.paymentStatus === "paid") {
    return apiError(409, "ALREADY_PAID", "Order has already been paid.");
  }
  if (order.status === "cancelled") {
    return apiError(409, "ORDER_CANCELLED", "Cannot pay for a cancelled order.");
  }

  // Only allow safe same-origin return URLs
  const origin = getPublicOrigin(req);
  const safeReturnUrl =
    returnUrl && returnUrl.startsWith(origin) ? returnUrl : undefined;

  try {
    const intent = await createUnifiedPaymentIntent({
      slug,
      order,
      config: snapshot.config,
      provider,
      returnUrl: safeReturnUrl,
    });
    await store.setIntentIndex(intent.intentId, { slug, orderId });
    await store.setIdempotent(fullIdem, intent, 900);
    return NextResponse.json(intent);
  } catch (err) {
    return apiError(400, "PAYMENT_INIT_FAILED", (err as Error).message);
  }
}
