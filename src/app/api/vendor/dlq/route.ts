import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { listDlqJobs } from "@/lib/sheets/dlq";

export async function GET(req: NextRequest) {
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }
  const jobs = await listDlqJobs();
  return NextResponse.json({ jobs });
}
