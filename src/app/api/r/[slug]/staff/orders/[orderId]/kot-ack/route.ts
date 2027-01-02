import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import {
  getStaffSessionFromRequest,
  isRoleAuthorized,
  verifyPrintBearer,
} from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, updateOrderRecord } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function POST(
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
  if (cookieOk && !bearerOk && !verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }

  let updated;
  try {
    updated = await updateOrderRecord(tenant, orderId, (cur) => ({
      ...cur,
      kotPrinted: true,
      updatedAt: new Date().toISOString(),
    }));
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (!updated) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");
  await getSSEHub().publish(`staff:${slug}`, "order.updated", updated);
  return NextResponse.json({ ok: true, kotPrinted: true });
}
