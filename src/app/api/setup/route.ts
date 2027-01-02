import { NextResponse, type NextRequest } from "next/server";
import { currencySymbolForCode } from "@/lib/domain/defaults";
import { TenantCreateSchema, type TenantRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { runMigrationsForTenant } from "@/lib/migrations/runner";
import { ACCESS_COOKIE, createStaffSession, CSRF_COOKIE, isSecureCookieEnv, REFRESH_COOKIE } from "@/lib/security/auth";
import { verifyOriginHeader } from "@/lib/security/csrf";
import { signTableQr } from "@/lib/security/qr-hmac";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { isGoogleSheetsConfigured } from "@/lib/sheets/pool";
import { listTenants, registerTenant, resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, isDemoTenant } from "@/lib/sheets/venue-service";

export async function GET() {
  const tenants = await listTenants(true);
  const realTenants = tenants.filter((t) => !isDemoTenant(t));
  return NextResponse.json({
    firstRunAvailable: realTenants.length === 0,
    sheetsConfigured: isGoogleSheetsConfigured(),
    existingCount: realTenants.length,
  });
}

export async function POST(req: NextRequest) {
  if (!verifyOriginHeader(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid request origin.");
  }

  const ip = getClientIp(req);
  const rl = await checkRateLimit(`setup:${ip}`, 300, 10);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many setup attempts. Try again shortly.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  const tenants = await listTenants(true);
  const realTenants = tenants.filter((t) => !isDemoTenant(t));
  if (realTenants.length > 0) {
    return apiError(
      403,
      "SETUP_LOCKED",
      "Initial venue is already set up. Use Vendor Console (/vendor) to onboard additional venues.",
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON body.");
  }

  const parsed = TenantCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid setup fields.", {
      details: parsed.error.flatten(),
    });
  }

  if (parsed.data.slug === "saffron-courtyard" || (await resolveTenant(parsed.data.slug))) {
    return apiError(409, "TENANT_EXISTS", `Slug "${parsed.data.slug}" is reserved or already registered.`);
  }

  if (parsed.data.sheetId !== "local" && !isGoogleSheetsConfigured()) {
    return apiError(
      400,
      "SHEETS_NOT_CONFIGURED",
      "Google Service Account environment variables are not configured yet. Choose Local Server Storage or configure GOOGLE_SA_POOL_JSON first.",
    );
  }

  const tenant: TenantRecord = {
    slug: parsed.data.slug,
    restaurantName: parsed.data.restaurantName,
    sheetId: parsed.data.sheetId,
    plan: parsed.data.plan,
    status: "active",
    saPoolKey: parsed.data.saPoolKey,
    ownerEmail: parsed.data.ownerEmail,
    ownerPhone: parsed.data.ownerPhone,
    createdAt: new Date().toISOString(),
    notes: parsed.data.notes || "Created via initial setup wizard",
  };

  // Migrate and verify target Google Sheet / local storage BEFORE registering in Master_Directory
  let mig: Awaited<ReturnType<typeof runMigrationsForTenant>>;
  try {
    mig = await runMigrationsForTenant(tenant, {
      restaurantName: parsed.data.restaurantName,
      currencyCode: parsed.data.currencyCode,
      currencySymbol: parsed.data.currencySymbol || currencySymbolForCode(parsed.data.currencyCode),
      timezone: parsed.data.timezone,
      taxPercent: parsed.data.taxPercent,
      adminPin: parsed.data.adminPin,
      staffPin: parsed.data.staffPin,
      kitchenPin: parsed.data.kitchenPin,
      tableCount: parsed.data.tableCount,
      roomCount: parsed.data.roomCount,
      includeSampleMenu: parsed.data.includeSampleMenu,
    });
  } catch (err) {
    return apiError(
      400,
      "SHEET_SETUP_FAILED",
      `Could not initialize spreadsheet/storage (${(err as Error).message}). Verify sharing permissions and retry.`,
    );
  }
  await registerTenant(tenant);

  const snap = await getVenueSnapshot(tenant.slug, true);
  const firstTable = snap?.tables.find((t) => t.active);
  const sampleQrPath =
    snap && firstTable
      ? `/r/${tenant.slug}/t/${encodeURIComponent(firstTable.tableId)}?sig=${signTableQr(
          snap.config.qrSecret,
          tenant.slug,
          firstTable.tableId,
          firstTable.qrVersion,
        )}`
      : "";

  // Auto-sign owner into the newly provisioned Admin Studio
  const session = await createStaffSession(tenant.slug, "admin");
  const secure = isSecureCookieEnv(req);
  const res = NextResponse.json(
    {
      ok: true,
      tenant,
      migration: mig,
      sampleQrPath,
      adminPath: `/r/${tenant.slug}/admin`,
      staffPath: `/r/${tenant.slug}/staff`,
      kitchenPath: `/r/${tenant.slug}/kitchen`,
    },
    { status: 201 },
  );

  res.cookies.set(ACCESS_COOKIE, session.accessToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 900,
  });
  res.cookies.set(REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: `/api/r/${tenant.slug}/auth`,
    maxAge: 12 * 3600,
  });
  res.cookies.set(CSRF_COOKIE, session.csrfToken, {
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 12 * 3600,
  });

  return res;
}
