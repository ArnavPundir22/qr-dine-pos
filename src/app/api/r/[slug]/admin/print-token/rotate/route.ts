import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { hashPin, randomHex } from "@/lib/security/crypto";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, saveVenueTabUpdate } from "@/lib/sheets/venue-service";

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

  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const rawToken = `pat_${randomHex(20)}`;
  const printAgentTokenHash = hashPin(rawToken);
  await saveVenueTabUpdate(tenant, {
    config: { ...snapshot.config, printAgentTokenHash },
  });

  // Returned once so admin can copy into scripts/print-agent.ts
  return NextResponse.json({ ok: true, printAgentToken: rawToken });
}
