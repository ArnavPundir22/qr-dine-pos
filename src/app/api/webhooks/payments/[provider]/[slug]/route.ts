import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { dispatchOrderAlerts } from "@/lib/notifications/dispatcher";
import { verifyRazorpayWebhookSignature } from "@/lib/payments/razorpay";
import { verifyStripeWebhookSignature } from "@/lib/payments/stripe";
import { getStore } from "@/lib/runtime";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { decryptSecret } from "@/lib/security/crypto";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import {
  getActiveOrdersAndCalls,
  getVenueSnapshot,
  updateOrderRecord,
} from "@/lib/sheets/venue-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string; slug: string }> },
) {
  const { provider, slug } = await context.params;
  if (provider !== "razorpay" && provider !== "stripe") {
    return apiError(404, "UNSUPPORTED_PROVIDER", "Unsupported payment webhook provider.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const snapshot = await getVenueSnapshot(slug);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const rawBody = await req.text();
  // Prefer dedicated webhook signing secret (whsec_* / Razorpay webhook secret); fall back to legacy paymentSecretEnc
  const webhookSecret = decryptSecret(
    snapshot.config.paymentWebhookSecretEnc || snapshot.config.paymentSecretEnc,
  );

  const signatureValid =
    provider === "razorpay"
      ? verifyRazorpayWebhookSignature(
          rawBody,
          req.headers.get("x-razorpay-signature"),
          webhookSecret,
        )
      : verifyStripeWebhookSignature(
          rawBody,
          req.headers.get("stripe-signature"),
          webhookSecret,
        );

  if (!signatureValid) {
    return apiError(401, "INVALID_WEBHOOK_SIGNATURE", "Webhook signature verification failed.");
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return apiError(400, "INVALID_JSON", "Invalid webhook JSON.");
  }

  let intentId = "";
  let altIntentId = "";
  let txnId = "";
  let metadataOrderId = "";
  let metadataSlug = "";
  let eventType: "captured" | "refunded" | "ignored" = "ignored";

  if (provider === "razorpay") {
    const evName = String(event.event ?? "");
    const payload = event.payload as Record<string, unknown> | undefined;
    const paymentEntity = (payload?.payment as Record<string, unknown> | undefined)?.entity as
      | Record<string, unknown>
      | undefined;
    const refundEntity = (payload?.refund as Record<string, unknown> | undefined)?.entity as
      | Record<string, unknown>
      | undefined;
    intentId = String(paymentEntity?.order_id ?? "");
    txnId = String(paymentEntity?.id ?? refundEntity?.payment_id ?? "");
    if (evName === "payment.captured" || evName === "order.paid") eventType = "captured";
    else if (evName.startsWith("refund.")) eventType = "refunded";
  } else {
    const evName = String(event.type ?? "");
    const obj = (event.data as Record<string, unknown> | undefined)?.object as
      | Record<string, unknown>
      | undefined;
    const meta = (obj?.metadata as Record<string, unknown> | undefined) ?? undefined;
    metadataOrderId = String(meta?.orderId ?? "");
    metadataSlug = String(meta?.slug ?? "");

    if (
      evName === "checkout.session.completed" ||
      evName === "checkout.session.async_payment_succeeded"
    ) {
      // Checkout sessions may initially lack payment_intent until completion; index both cs_... and pi_...
      const piId = obj?.payment_intent ? String(obj.payment_intent) : "";
      const sessId = obj?.id ? String(obj.id) : "";
      intentId = piId || sessId;
      altIntentId = piId && sessId ? sessId : "";
      txnId = piId || sessId;
      if (String(obj?.payment_status ?? "") === "paid") eventType = "captured";
    } else if (evName === "charge.refunded") {
      eventType = "refunded";
      const piId = obj?.payment_intent ? String(obj.payment_intent) : "";
      const chId = obj?.id ? String(obj.id) : "";
      intentId = piId || chId;
      altIntentId = piId && chId ? chId : "";
      txnId = chId || piId;
    } else {
      intentId = String(obj?.id ?? "");
      const latestCharge = obj?.latest_charge ? String(obj.latest_charge) : "";
      txnId = latestCharge || intentId;
      altIntentId = latestCharge && intentId ? latestCharge : "";
      if (evName === "payment_intent.succeeded") eventType = "captured";
    }
  }

  if (eventType === "ignored" || (!intentId && !altIntentId && !metadataOrderId)) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const store = getStore();
  const indexed =
    (intentId ? await store.getIntentIndex(intentId) : null) ??
    (altIntentId ? await store.getIntentIndex(altIntentId) : null);

  if (indexed && indexed.slug !== slug) {
    return apiError(403, "INTENT_TENANT_MISMATCH", "Intent does not belong to target venue.");
  }
  if (!indexed && metadataSlug && metadataSlug !== slug) {
    return apiError(403, "INTENT_TENANT_MISMATCH", "Webhook metadata slug mismatch.");
  }

  const dedupKey = `wh_txn:${slug}:${txnId}:${eventType}`;
  const whOutcome = await store.withLock(`wh:${slug}:${txnId || intentId}:${eventType}`, 15_000, async () => {
    // Deduplicate on payment_txn_id inside lock to prevent concurrent webhook double-processing
    if (txnId && (await store.getIdempotent(dedupKey))) {
      return { status: "dedup" as const };
    }

    const { orders } = await getActiveOrdersAndCalls(tenant);
    const metaOrderId = !metadataSlug || metadataSlug === slug ? metadataOrderId : "";
    const targetOrder = indexed
      ? orders.find((o) => o.orderId === indexed!.orderId)
      : (metaOrderId ? orders.find((o) => o.orderId === metaOrderId) : undefined) ??
        orders.find(
          (o) =>
            Boolean(o.paymentTxnId) &&
            (o.paymentTxnId === txnId ||
              (Boolean(intentId) && o.paymentTxnId === intentId) ||
              (Boolean(altIntentId) && o.paymentTxnId === altIntentId)),
        );

    if (!targetOrder) {
      return { status: "missing" as const };
    }

    // Ensure future events (e.g. charge.refunded referencing pi_... or ch_...) resolve via intentIndex
    if (intentId && (!indexed || intentId !== altIntentId)) {
      await store.setIntentIndex(intentId, { slug, orderId: targetOrder.orderId });
    }
    if (altIntentId) {
      await store.setIntentIndex(altIntentId, { slug, orderId: targetOrder.orderId });
    }

    const wasAwaiting = targetOrder.status === "awaiting_payment";
    const updated = await updateOrderRecord(tenant, targetOrder.orderId, (cur) => ({
      ...cur,
      status: eventType === "captured" && cur.status === "awaiting_payment" ? "pending" : cur.status,
      paymentStatus: eventType === "refunded" ? "refunded" : "paid",
      paymentMethod: provider,
      paymentTxnId: txnId || cur.paymentTxnId,
      updatedAt: new Date().toISOString(),
    }));

    if (txnId) await store.setIdempotent(dedupKey, true, 86400);
    return { status: "processed" as const, wasAwaiting, updated };
  });

  if (whOutcome.status === "dedup") {
    return NextResponse.json({ ok: true, deduplicated: true });
  }
  if (whOutcome.status === "missing") {
    return NextResponse.json({ ok: true, orderMissing: true });
  }

  const { wasAwaiting, updated } = whOutcome;

  if (updated) {
    const hub = getSSEHub();
    if (eventType === "captured" && wasAwaiting) {
      await hub.publish(`staff:${tenant.slug}`, "order.created", updated);
      if (snapshot.config.autoPrintKot) {
        await hub.publish(`print:${tenant.slug}`, "print.kot", {
          orderId: updated.orderId,
          tableLabel: updated.tableLabel,
        });
      }
      dispatchOrderAlerts(tenant.slug, snapshot.config, updated);
    } else {
      await hub.publish(`staff:${tenant.slug}`, "order.updated", updated);
    }
    await hub.publish(`order:${tenant.slug}:${updated.orderId}`, "order.paid", {
      orderId: updated.orderId,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
      updatedAt: updated.updatedAt,
    });
  }

  return NextResponse.json({ ok: true });
}
