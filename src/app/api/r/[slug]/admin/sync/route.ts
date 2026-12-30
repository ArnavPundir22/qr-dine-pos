import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getActiveOrdersAndCalls, getVenueSnapshot } from "@/lib/sheets/venue-service";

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

  const [snapshot] = await Promise.all([
    getVenueSnapshot(slug, true),
    getActiveOrdersAndCalls(tenant, true),
  ]);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  await getSSEHub().publish(`staff:${slug}`, "menu.synced", { loadedAt: snapshot.loadedAt });
  return NextResponse.json({
    ok: true,
    loadedAt: snapshot.loadedAt,
    menuCount: snapshot.menu.length,
    warnings: snapshot.warnings,
  });
}
