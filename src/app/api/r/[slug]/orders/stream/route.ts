import { type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { verifyTrackerToken } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getOrderById } from "@/lib/sheets/venue-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const orderId = req.nextUrl.searchParams.get("orderId")?.trim() ?? "";
  const token = req.nextUrl.searchParams.get("token")?.trim() ?? "";

  if (!orderId || !verifyTrackerToken(orderId, slug, token)) {
    return apiError(403, "INVALID_TRACKER_TOKEN", "Invalid order tracker credentials.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const order = await getOrderById(tenant, orderId);
  if (!order) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");

  return getSSEHub().createResponse(
    `order:${slug}:${orderId}`,
    {
      orderId: order.orderId,
      status: order.status,
      paymentStatus: order.paymentStatus,
      updatedAt: order.updatedAt,
    },
    req.signal,
  );
}
