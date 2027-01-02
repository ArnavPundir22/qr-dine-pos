import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { computeOrderPricing } from "@/lib/domain/pricing";
import { OrderCreateSchema, type OrderRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { dispatchOrderAlerts, dispatchPaymentDueAlert } from "@/lib/notifications/dispatcher";
import { getStore } from "@/lib/runtime";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { signTrackerToken, verifyTableQr } from "@/lib/security/qr-hmac";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { formatLocalDate } from "@/lib/sheets/parser";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { createOrderRecord, getVenueSnapshot } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`order:${slug}:${ip}`, 60, 20);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many order attempts. Please wait a moment.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  const idemKey = req.headers.get("idempotency-key")?.trim();
  if (!idemKey || idemKey.length < 8 || idemKey.length > 128) {
    return apiError(400, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required.");
  }

  let bodyRaw: unknown;
  try {
    bodyRaw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON request body.");
  }

  const parsed = OrderCreateSchema.safeParse(bodyRaw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid order payload.", {
      details: parsed.error.flatten(),
    });
  }
  const input = parsed.data;

  const store = getStore();
  const fullIdemKey = `order:${slug}:${input.tableId}:${idemKey}`;
  const existingResponse = await store.getIdempotent<Record<string, unknown>>(fullIdemKey);
  if (existingResponse) {
    return NextResponse.json(existingResponse, { status: 201 });
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");
  if (tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "Ordering is temporarily unavailable for this venue.");
  }

  const snapshot = await getVenueSnapshot(slug);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");
  if (!snapshot.config.isOpen) {
    return apiError(403, "VENUE_CLOSED", "Kitchen is currently closed and not accepting orders.");
  }

  const table = snapshot.tables.find((t) => t.tableId === input.tableId);
  if (!table || !table.active) {
    return apiError(404, "TABLE_INACTIVE", "This table or room is currently inactive.");
  }

  if (!verifyTableQr(snapshot.config.qrSecret, tenant.slug, table.tableId, table.qrVersion, input.sig)) {
    return apiError(403, "INVALID_QR_SIG", "Invalid QR signature. Please scan the table QR again.");
  }

  if (table.type === "room" && !snapshot.config.roomServiceEnabled) {
    return apiError(403, "ROOM_SERVICE_DISABLED", "In-room ordering is currently paused.");
  }

  // Enforce configured payment mode & ensure online payment has a configured gateway or UPI VPA/QR
  const hasAnyOnlinePayMethod =
    snapshot.config.paymentProvider !== "none" ||
    Boolean(snapshot.config.upiVpa.trim() || snapshot.config.upiQrUrl.trim());
  if (
    input.paymentPreference === "online" &&
    (snapshot.config.paymentMode === "counter_only" || !hasAnyOnlinePayMethod)
  ) {
    return apiError(400, "PAYMENT_MODE_DISABLED", "Online payment is disabled or not configured for this venue.");
  }
  if (input.paymentPreference === "counter" && snapshot.config.paymentMode === "online_only") {
    return apiError(400, "PAYMENT_MODE_REQUIRED", "Online payment is required before submitting.");
  }

  const priced = computeOrderPricing({
    itemsInput: input.items,
    menu: snapshot.menu,
    coupons: snapshot.coupons,
    couponCode: input.couponCode,
    config: snapshot.config,
    enforceClientPriceMatch: true,
  });

  if (!priced.ok) {
    return apiError(priced.status, priced.code, priced.message, { details: priced.details });
  }

  const awaitOnlineFirst =
    input.paymentPreference === "online" && snapshot.config.payBeforeKitchen;

  let outcome:
    | { replay: true; body: Record<string, unknown> }
    | { replay: false; body: Record<string, unknown>; order: OrderRecord };

  try {
    outcome = await store.withLock(`idem:${fullIdemKey}`, 20_000, async () => {
      const hit = await store.getIdempotent<Record<string, unknown>>(fullIdemKey);
      if (hit) return { replay: true, body: hit };

      const nowIso = new Date().toISOString();
      const localDate = formatLocalDate(nowIso, snapshot.config.timezone);
      const dateCompact = localDate.replace(/-/g, "");
      const suffix = crypto.randomBytes(4).toString("hex").toUpperCase();
      const orderId = `ORD-${dateCompact}-${suffix}`;
      // Never auto-trust guest checkout clicks: hold awaiting_payment when payBeforeKitchen is enabled,
      // or keep unpaid (VERIFY UPI) until staff confirms Soundbox/app or webhook fires.
      const order: OrderRecord = {
        orderId,
        createdAt: nowIso,
        localDate,
        tableId: table.tableId,
        tableLabel: `${table.label} (${table.zone})`,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        items: priced.lines,
        itemsSummary: priced.itemsSummary,
        subtotal: priced.subtotal,
        discountAmount: priced.discountAmount,
        couponCode: priced.couponCode,
        tax: priced.tax,
        serviceCharge: priced.serviceCharge,
        total: priced.total,
        orderNote: input.orderNote,
        status: awaitOnlineFirst ? "awaiting_payment" : "pending",
        paymentStatus: "unpaid",
        paymentMethod: input.paymentPreference === "online" ? "upi" : "counter",
        paymentTxnId: input.upiRef || "",
        updatedAt: nowIso,
        kotPrinted: false,
        idempotencyKey: idemKey,
      };

      await createOrderRecord(tenant, order);

      const trackerToken = signTrackerToken(order.orderId, tenant.slug);
      const responseBody = {
        orderId: order.orderId,
        status: order.status,
        paymentStatus: order.paymentStatus,
        tableLabel: order.tableLabel,
        items: order.items,
        subtotal: order.subtotal,
        discountAmount: order.discountAmount,
        couponCode: order.couponCode,
        tax: order.tax,
        serviceCharge: order.serviceCharge,
        total: order.total,
        createdAt: order.createdAt,
        trackerToken,
      };

      await store.setIdempotent(fullIdemKey, responseBody, 900);
      return { replay: false, body: responseBody, order };
    });
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (outcome.replay) {
    return NextResponse.json(outcome.body, { status: 201 });
  }

  const order = outcome.order;
  if (!awaitOnlineFirst) {
    const hub = getSSEHub();
    await hub.publish(`staff:${tenant.slug}`, "order.created", order);
    if (snapshot.config.autoPrintKot) {
      await hub.publish(`print:${tenant.slug}`, "print.kot", {
        orderId: order.orderId,
        tableLabel: order.tableLabel,
      });
    }
    dispatchOrderAlerts(tenant.slug, snapshot.config, order);
  } else if (
    snapshot.config.paymentProvider === "upi_static" ||
    snapshot.config.paymentProvider === "none"
  ) {
    // Hold-before-kitchen manual UPI needs staff confirmation via Telegram/POS to release to Kitchen
    await getSSEHub().publish(`staff:${tenant.slug}`, "order.created", order);
    dispatchPaymentDueAlert(tenant.slug, snapshot.config, order, false);
  }

  return NextResponse.json(outcome.body, { status: 201 });
}
