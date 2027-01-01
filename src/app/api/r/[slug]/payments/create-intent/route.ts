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

  // Only allow exact same-origin return URLs (blocks prefix bypass like https://origin.evil.com)
  const origin = getPublicOrigin(req);
  let safeReturnUrl: string | undefined;
  if (returnUrl) {
    try {
      const parsedReturn = new URL(returnUrl);
      if (parsedReturn.origin === origin) {
        safeReturnUrl = parsedReturn.toString();
      }
    } catch {
      safeReturnUrl = undefined;
    }
  }

  try {
    const intent = await store.withLock(`idem:${fullIdem}`, 15_000, async () => {
      const hit = await store.getIdempotent<Record<string, unknown>>(fullIdem);
      if (hit) return hit;

      const created = await createUnifiedPaymentIntent({
        slug,
        order,
        config: snapshot.config,
        provider,
        returnUrl: safeReturnUrl,
      });
      await store.setIntentIndex(created.intentId, { slug, orderId });
      await store.setIdempotent(fullIdem, created, 900);
      return created;
    });
    return NextResponse.json(intent);
  } catch (err) {
    return apiError(400, "PAYMENT_INIT_FAILED", (err as Error).message);
  }
}
