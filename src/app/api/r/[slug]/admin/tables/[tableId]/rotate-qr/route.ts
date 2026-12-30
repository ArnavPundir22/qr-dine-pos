import { NextResponse, type NextRequest } from "next/server";
import { apiError, getPublicOrigin } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { signTableQr } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, saveVenueTabUpdate } from "@/lib/sheets/venue-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string; tableId: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug, tableId } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const target = snapshot.tables.find((t) => t.tableId === tableId);
  if (!target) return apiError(404, "TABLE_NOT_FOUND", "Table not found.");

  const nextTables = snapshot.tables.map((t) =>
    t.tableId === tableId ? { ...t, qrVersion: t.qrVersion + 1 } : t,
  );
  const updated = await saveVenueTabUpdate(tenant, { tables: nextTables });
  const rotatedTable = updated.tables.find((t) => t.tableId === tableId)!;
  const sig = signTableQr(updated.config.qrSecret, slug, rotatedTable.tableId, rotatedTable.qrVersion);

  return NextResponse.json({
    ok: true,
    table: {
      ...rotatedTable,
      sig,
      qrUrl: `${getPublicOrigin(req)}/r/${slug}/t/${encodeURIComponent(rotatedTable.tableId)}?sig=${sig}`,
    },
  });
}
