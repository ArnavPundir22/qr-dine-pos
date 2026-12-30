import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { listDlqJobs } from "@/lib/sheets/dlq";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const jobs = await listDlqJobs(slug);
  return NextResponse.json({ jobs });
}
