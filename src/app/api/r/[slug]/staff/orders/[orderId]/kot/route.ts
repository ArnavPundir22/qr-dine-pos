import { NextResponse, type NextRequest } from "next/server";
import { buildKotPayload } from "@/lib/domain/kot";
import { apiError } from "@/lib/http";
import {
  getStaffSessionFromRequest,
  isRoleAuthorized,
  verifyPrintBearer,
} from "@/lib/security/auth";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getOrderById, getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string; orderId: string }> },
) {
  const { slug, orderId } = await context.params;
  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const session = getStaffSessionFromRequest(req, slug);
  const cookieOk = isRoleAuthorized(session, slug, ["staff", "kitchen", "admin"]);
  const bearerOk = verifyPrintBearer(req, snapshot.config);
  if (!cookieOk && !bearerOk) {
    return apiError(401, "AUTH_REQUIRED", "Staff session or print token required.");
  }

  const order = await getOrderById(tenant, orderId);
  if (!order) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");

  return NextResponse.json(buildKotPayload(order, snapshot.config));
}
