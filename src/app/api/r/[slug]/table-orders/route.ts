import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { verifyTableQr } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const tableId = req.nextUrl.searchParams.get("tableId")?.trim() ?? "";
  const sig = req.nextUrl.searchParams.get("sig")?.trim() ?? "";

  const tenant = await resolveTenant(slug);
  const snapshot = await getVenueSnapshot(slug);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const table = snapshot.tables.find((t) => t.tableId === tableId && t.active);
  if (!table || !verifyTableQr(snapshot.config.qrSecret, slug, table.tableId, table.qrVersion, sig)) {
    return apiError(403, "INVALID_QR_SIG", "Invalid table QR.");
  }

  // Order history is strictly scoped to each guest's own device via signed tracker tokens;
  // never expose previous or other devices' orders for a table to new/incognito sessions.
  return NextResponse.json({ enabled: false, orders: [] });
}
