import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { initializeMasterDirectorySheet } from "@/lib/sheets/pool";

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  try {
    const result = await initializeMasterDirectorySheet();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return apiError(400, "MASTER_INIT_FAILED", (err as Error).message);
  }
}
