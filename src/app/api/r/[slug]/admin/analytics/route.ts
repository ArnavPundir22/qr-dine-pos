import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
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

  const [snapshot, activeData, feedback] = await Promise.all([
    getVenueSnapshot(slug),
    getActiveOrdersAndCalls(tenant),
    listFeedbackRecords(tenant),
  ]);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const validOrders = activeData.orders.filter(
    (o) => o.status !== "cancelled" && o.status !== "awaiting_payment",
  );
  const grossRevenue = validOrders.reduce((acc, o) => acc + o.total, 0);
  const paidRevenue = validOrders
    .filter((o) => o.paymentStatus === "paid")
    .reduce((acc, o) => acc + o.total, 0);
  const onlineRevenue = validOrders
    .filter((o) => o.paymentStatus === "paid" && ["razorpay", "stripe", "upi"].includes(o.paymentMethod))
    .reduce((acc, o) => acc + o.total, 0);

  const dishCounts = new Map<string, { name: string; qty: number; revenue: number }>();
  for (const order of validOrders) {
    for (const item of order.items) {
      const cur = dishCounts.get(item.id) ?? { name: item.name, qty: 0, revenue: 0 };
      cur.qty += item.qty;
      cur.revenue += item.lineTotal;
      dishCounts.set(item.id, cur);
    }
  }
  const topDishes = [...dishCounts.values()].sort((a, b) => b.qty - a.qty).slice(0, 8);

  const resolvedCalls = activeData.calls.filter((c) => c.status === "resolved" && c.resolvedAt);
  let totalWaiterMs = 0;
  for (const c of resolvedCalls) {
    const diff = Date.parse(c.resolvedAt) - Date.parse(c.createdAt);
    if (diff > 0) totalWaiterMs += diff;
  }
  const avgWaiterSlaSec =
    resolvedCalls.length > 0 ? Math.round(totalWaiterMs / resolvedCalls.length / 1000) : 0;

  const avgRating =
    feedback.length > 0
      ? Math.round((feedback.reduce((s, f) => s + f.rating, 0) / feedback.length) * 10) / 10
      : 0;

  return NextResponse.json({
    orderCount: validOrders.length,
    grossRevenue: Math.round(grossRevenue * 100) / 100,
    paidRevenue: Math.round(paidRevenue * 100) / 100,
    onlineRevenue: Math.round(onlineRevenue * 100) / 100,
    counterRevenue: Math.round((paidRevenue - onlineRevenue) * 100) / 100,
    openCalls: activeData.calls.filter((c) => c.status !== "resolved").length,
    avgWaiterSlaSec,
    avgRating,
    feedbackCount: feedback.length,
    topDishes,
  });
}
