import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { saveVenueTabUpdate } from "@/lib/sheets/venue-service";

const CouponsArraySchema = z.array(
  z.object({
    code: z.string().trim().toUpperCase().min(2).max(24),
    discountType: z.enum(["percent", "flat"]),
    discountValue: z.number().positive().finite(),
    minOrderAmount: z.number().nonnegative().default(0),
    maxDiscount: z.number().nonnegative().default(0),
    expiresAt: z.string().trim().default(""),
    active: z.boolean(),
  }),
);

export async function PUT(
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

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = CouponsArraySchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid coupons payload.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const updated = await saveVenueTabUpdate(tenant, { coupons: parsed.data });
  return NextResponse.json({ ok: true, coupons: updated.coupons });
}
