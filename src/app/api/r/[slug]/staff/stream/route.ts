import { type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { listDlqJobs } from "@/lib/sheets/dlq";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["staff", "kitchen", "admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Staff PIN required.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const dlqJobs = await listDlqJobs(slug);
  return getSSEHub().createResponse(
    `staff:${slug}`,
    { serverTime: new Date().toISOString(), dlqCount: dlqJobs.length },
    req.signal,
  );
}
