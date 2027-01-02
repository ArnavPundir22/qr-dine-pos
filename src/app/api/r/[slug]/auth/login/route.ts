import { NextResponse, type NextRequest } from "next/server";
import { StaffLoginSchema } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import {
  ACCESS_COOKIE,
  createStaffSession,
  CSRF_COOKIE,
  isSecureCookieEnv,
  REFRESH_COOKIE,
  verifyRolePin,
} from "@/lib/security/auth";
import { verifyOriginHeader } from "@/lib/security/csrf";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyOriginHeader(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid request origin.");
  }

  const { slug } = await context.params;
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`pinfail:${slug}:${ip}`, 600, 10);
  if (!rl.allowed) {
    return apiError(429, "PIN_LOCKED", "Too many login attempts. Try again in 10 minutes.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON body.");
  }

  const parsed = StaffLoginSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid role or PIN format.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");
  if (tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "This venue is currently suspended.");
  }

  const snapshot = await getVenueSnapshot(slug);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  if (!verifyRolePin(snapshot.config, parsed.data.role, parsed.data.pin)) {
    const failBucket = await checkRateLimit(`pin_strict:${slug}:${ip}`, 600, 5);
    if (!failBucket.allowed) {
      return apiError(429, "PIN_LOCKED", "Too many failed PINs. Locked for 10 minutes.", {
        retryAfterSec: failBucket.retryAfterSec,
      });
    }
    return apiError(401, "INVALID_PIN", "Incorrect PIN for selected role.");
  }

  const session = await createStaffSession(tenant.slug, parsed.data.role);
  const secure = isSecureCookieEnv(req);
  const res = NextResponse.json({
    ok: true,
    role: parsed.data.role,
    csrfToken: session.csrfToken,
  });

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
