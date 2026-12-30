import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { runMigrationsForTenant } from "@/lib/migrations/runner";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { listTenants } from "@/lib/sheets/tenant-resolver";

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  const tenants = await listTenants(true);
  const results = [];
  for (const t of tenants) {
    if (t.status !== "active") continue;
    results.push(await runMigrationsForTenant(t));
  }

  return NextResponse.json({ ok: true, results });
}
