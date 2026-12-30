import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { StaffRoleEnum } from "@/lib/domain/schemas";
import { apiError, getPublicOrigin } from "@/lib/http";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { createOneTimeResetLink } from "@/lib/security/reset-links";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";

const Schema = z.object({
  slug: z.string().trim().min(2),
  role: StaffRoleEnum.default("admin"),
});

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = Schema.safeParse(raw);
  if (!parsed.success) return apiError(400, "VALIDATION_ERROR", "Invalid reset-link request.");

  const tenant = await resolveTenant(parsed.data.slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Tenant not found.");

  const link = await createOneTimeResetLink(tenant.slug, parsed.data.role);
  return NextResponse.json({
    ok: true,
    resetUrl: `${getPublicOrigin(req)}${link.urlPath}`,
    expiresAt: link.expiresAt,
  });
}
