import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { archiveOldVenueRecords } from "@/lib/sheets/archive";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const summary = await archiveOldVenueRecords(tenant, 30);
  return NextResponse.json({ ok: true, ...summary });
}
