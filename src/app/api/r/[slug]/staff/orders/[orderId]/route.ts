import { NextResponse, type NextRequest } from "next/server";
import { canTransitionOrderStatus } from "@/lib/domain/pricing";
import { OrderPatchSchema, type OrderRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import {
  dispatchOrderAlerts,
  dispatchOrderReadyAlert,
  dispatchPaymentDueAlert,
  syncTelegramMessageStatus,
} from "@/lib/notifications/dispatcher";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, updateOrderRecord } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slug: string; orderId: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }

  const { slug, orderId } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["staff", "kitchen", "admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Staff PIN required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = OrderPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid order update payload.");
  }

  const patch = parsed.data;
  if (patch.status === "served" && session!.role === "kitchen") {
    return apiError(403, "ROLE_FORBIDDEN", "Only floor staff or admin can mark orders served.");
  }
  if (patch.paymentStatus === "refunded" && session!.role !== "admin") {
    return apiError(403, "ROLE_FORBIDDEN", "Only admin can mark orders refunded.");
  }
  if ((patch.paymentStatus || patch.paymentMethod) && session!.role === "kitchen") {
    return apiError(403, "ROLE_FORBIDDEN", "Kitchen cannot modify payment status.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  let invalidFromStatus = "";
  let prevStatus = "";
  let updated: OrderRecord | null = null;

  try {
    updated = await updateOrderRecord(tenant, orderId, (cur) => {
      prevStatus = cur.status;
      if (patch.status && !canTransitionOrderStatus(cur.status, patch.status)) {
        invalidFromStatus = cur.status;
        return cur;
      }
      return {
        ...cur,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.paymentStatus ? { paymentStatus: patch.paymentStatus } : {}),
        ...(patch.paymentMethod ? { paymentMethod: patch.paymentMethod } : {}),
        ...(patch.paymentMethod && patch.paymentMethod !== "upi" && cur.paymentMethod === "upi"
          ? { paymentTxnId: "" }
          : {}),
        ...(typeof patch.kotPrinted === "boolean" ? { kotPrinted: patch.kotPrinted } : {}),
        updatedAt: new Date().toISOString(),
      };
    });
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (!updated) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");
  if (invalidFromStatus) {
    return apiError(
      409,
      "INVALID_STATE_TRANSITION",
      `Cannot transition order from "${invalidFromStatus}" to "${patch.status}".`,
    );
  }

  const wasAwaiting = prevStatus === "awaiting_payment" && updated.status === "pending";
  const becameReady = prevStatus !== "ready" && updated.status === "ready";
  const becameServed = prevStatus !== "served" && updated.status === "served";

  const hub = getSSEHub();
  if (wasAwaiting) {
    const snapshot = await getVenueSnapshot(slug);
    await hub.publish(`staff:${tenant.slug}`, "order.created", updated);
    if (snapshot?.config.autoPrintKot) {
      await hub.publish(`print:${tenant.slug}`, "print.kot", {
        orderId: updated.orderId,
        tableLabel: updated.tableLabel,
      });
    }
    if (snapshot) dispatchOrderAlerts(tenant.slug, snapshot.config, updated);
  } else {
    await hub.publish(`staff:${tenant.slug}`, "order.updated", updated);
    if (becameReady) {
      const snapshot = await getVenueSnapshot(slug);
      if (snapshot) dispatchOrderReadyAlert(tenant.slug, snapshot.config, updated);
    } else if (becameServed && updated.paymentStatus === "unpaid") {
      const snapshot = await getVenueSnapshot(slug);
      if (snapshot) dispatchPaymentDueAlert(tenant.slug, snapshot.config, updated, false);
    }
  }
  await hub.publish(`order:${tenant.slug}:${updated.orderId}`, "order.updated", {
    orderId: updated.orderId,
    status: updated.status,
    paymentStatus: updated.paymentStatus,
    updatedAt: updated.updatedAt,
  });

  if (patch.status === "preparing" || patch.status === "ready") {
    void syncTelegramMessageStatus({
      slug: tenant.slug,
      kind: "order_kitchen",
      targetId: updated.orderId,
      statusLine: `${updated.status.toUpperCase()} (POS)`,
      removeAction: patch.status === "preparing" ? "prep" : undefined,
      clearAllButtons: patch.status === "ready",
    });
  } else if (patch.status === "served") {
    void syncTelegramMessageStatus({
      slug: tenant.slug,
      kind: "order_ready",
      targetId: updated.orderId,
      statusLine: "SERVED (POS)",
      clearAllButtons: true,
    });
  } else if (patch.status === "cancelled") {
    for (const kind of ["order_kitchen", "order_ready", "order_pay"] as const) {
      void syncTelegramMessageStatus({
        slug: tenant.slug,
        kind,
        targetId: updated.orderId,
        statusLine: "CANCELLED (POS)",
        clearAllButtons: true,
      });
    }
  }
  if (patch.paymentStatus === "paid" || (patch.paymentMethod && updated.paymentStatus === "paid")) {
    void syncTelegramMessageStatus({
      slug: tenant.slug,
      kind: "order_pay",
      targetId: updated.orderId,
      statusLine: `PAID · ${updated.paymentMethod.toUpperCase()} (POS)`,
      clearAllButtons: true,
    });
  }

  return NextResponse.json(updated);
}
