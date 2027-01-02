import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { computeOrderPricing } from "@/lib/domain/pricing";
import { StaffManualOrderSchema, type OrderRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { dispatchOrderAlerts } from "@/lib/notifications/dispatcher";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { formatLocalDate } from "@/lib/sheets/parser";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { createOrderRecord, getVenueSnapshot } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["staff", "admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Waiter or Admin PIN required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = StaffManualOrderSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid manual order payload.", {
      details: parsed.error.flatten(),
    });
  }

  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const table = snapshot.tables.find((t) => t.tableId === parsed.data.tableId && t.active);
  if (!table) return apiError(404, "TABLE_INACTIVE", "Selected table/room is inactive.");

  const priced = computeOrderPricing({
    itemsInput: parsed.data.items,
    menu: snapshot.menu,
    coupons: snapshot.coupons,
    couponCode: parsed.data.couponCode,
    config: snapshot.config,
    enforceClientPriceMatch: false,
  });

  if (!priced.ok) {
    return apiError(priced.status, priced.code, priced.message, { details: priced.details });
  }

  const nowIso = new Date().toISOString();
  const localDate = formatLocalDate(nowIso, snapshot.config.timezone);
  const orderId = `ORD-${localDate.replace(/-/g, "")}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  const order: OrderRecord = {
    orderId,
    createdAt: nowIso,
    localDate,
    tableId: table.tableId,
    tableLabel: `${table.label} (${table.zone})`,
    customerName: parsed.data.customerName || "Staff Entry",
    customerPhone: "",
    items: priced.lines,
    itemsSummary: priced.itemsSummary,
    subtotal: priced.subtotal,
    discountAmount: priced.discountAmount,
    couponCode: priced.couponCode,
    tax: priced.tax,
    serviceCharge: priced.serviceCharge,
    total: priced.total,
    orderNote: parsed.data.orderNote,
    status: "pending",
    paymentStatus: "unpaid",
    paymentMethod: "counter",
    paymentTxnId: "",
    updatedAt: nowIso,
    kotPrinted: false,
    idempotencyKey: `staff-${crypto.randomUUID()}`,
  };

  try {
    await createOrderRecord(tenant, order);
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  const hub = getSSEHub();
  await hub.publish(`staff:${tenant.slug}`, "order.created", order);
  if (snapshot.config.autoPrintKot) {
    await hub.publish(`print:${tenant.slug}`, "print.kot", {
      orderId: order.orderId,
      tableLabel: order.tableLabel,
    });
  }
  dispatchOrderAlerts(tenant.slug, snapshot.config, order);

  return NextResponse.json(order, { status: 201 });
}
