import { type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import {
  getStaffSessionFromRequest,
  isRoleAuthorized,
  verifyPrintBearer,
} from "@/lib/security/auth";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const session = getStaffSessionFromRequest(req, slug);
  const cookieOk = isRoleAuthorized(session, slug, ["staff", "kitchen", "admin"]);
  const bearerOk = verifyPrintBearer(req, snapshot.config);

  if (!cookieOk && !bearerOk) {
    return apiError(401, "AUTH_REQUIRED", "Staff session or scoped print agent token required.");
  }

  return getSSEHub().createResponse(
    `print:${slug}`,
    { serverTime: new Date().toISOString(), slug },
    req.signal,
  );
}
