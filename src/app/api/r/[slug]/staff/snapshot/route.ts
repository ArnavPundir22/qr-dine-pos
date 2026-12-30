import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { listDlqJobs } from "@/lib/sheets/dlq";
import { formatLocalDate } from "@/lib/sheets/parser";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getActiveOrdersAndCalls, getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["staff", "kitchen", "admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Staff PIN required.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  const [snapshot, activeData, dlqJobs] = await Promise.all([
    getVenueSnapshot(slug),
    getActiveOrdersAndCalls(tenant),
    listDlqJobs(slug),
  ]);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const todayLocal = formatLocalDate(new Date().toISOString(), snapshot.config.timezone);

  // Midnight-safe: return ALL non-terminal orders regardless of date + today's terminal orders
  const visibleOrders = activeData.orders.filter((o) => {
    const isNonTerminal = o.status !== "served" && o.status !== "cancelled";
    return isNonTerminal || o.localDate === todayLocal;
  });

  const thirtyMinAgo = Date.now() - 30 * 60 * 1000;
  const visibleCalls = activeData.calls.filter((c) => {
    if (c.status === "resolved") {
      return formatLocalDate(c.createdAt, snapshot.config.timezone) === todayLocal;
    }
    const ts = Date.parse(c.createdAt);
    return Number.isNaN(ts) || ts >= thirtyMinAgo;
  });

  return NextResponse.json({
    venue: {
      slug: tenant.slug,
      name: snapshot.config.restaurantName,
      gstNumber: snapshot.config.gstNumber,
      currencySymbol: snapshot.config.currencySymbol,
      currencyCode: snapshot.config.currencyCode,
      upiVpa: snapshot.config.upiVpa,
      upiQrUrl: snapshot.config.upiQrUrl ?? "",
      isOpen: snapshot.config.isOpen,
      autoPrintKot: snapshot.config.autoPrintKot,
    },
    role: session!.role,
    tables: snapshot.tables,
    menu: snapshot.menu.filter((m) => m.available),
    orders: visibleOrders,
    calls: visibleCalls,
    dlqCount: dlqJobs.length,
  });
}
