import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { verifyTrackerToken } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getOrderById } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string; orderId: string }> },
) {
  const { slug, orderId } = await context.params;
  const token = req.nextUrl.searchParams.get("token")?.trim() ?? "";

  if (!verifyTrackerToken(orderId, slug, token)) {
    return apiError(403, "INVALID_TRACKER_TOKEN", "Invalid order tracker token.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const order = await getOrderById(tenant, orderId);
  if (!order) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");

  return NextResponse.json({
    orderId: order.orderId,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    tableLabel: order.tableLabel,
    items: order.items,
    subtotal: order.subtotal,
    discountAmount: order.discountAmount,
    couponCode: order.couponCode,
    tax: order.tax,
    serviceCharge: order.serviceCharge,
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  });
}
