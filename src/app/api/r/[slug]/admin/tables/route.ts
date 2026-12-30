import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { TableTypeEnum } from "@/lib/domain/schemas";
import { apiError, getPublicOrigin } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { signTableQr } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { saveVenueTabUpdate } from "@/lib/sheets/venue-service";

const TablesArraySchema = z.array(
  z.object({
    tableId: z.string().trim().min(1).max(16).regex(/^[A-Za-z0-9_-]+$/),
    label: z.string().trim().min(1).max(60),
    zone: z.string().trim().min(1).max(60),
    type: TableTypeEnum,
    active: z.boolean(),
    qrVersion: z.number().int().min(1).default(1),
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

  const parsed = TablesArraySchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid tables payload.", {
      details: parsed.error.flatten(),
    });
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const updated = await saveVenueTabUpdate(tenant, { tables: parsed.data });
  const origin = getPublicOrigin(req);
  const tablesWithQr = updated.tables.map((t) => {
    const sig = signTableQr(updated.config.qrSecret, slug, t.tableId, t.qrVersion);
    return { ...t, sig, qrUrl: `${origin}/r/${slug}/t/${encodeURIComponent(t.tableId)}?sig=${sig}` };
  });
  return NextResponse.json({ ok: true, tables: tablesWithQr });
}
