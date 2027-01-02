import { NextResponse, type NextRequest } from "next/server";
import { VendorLoginSchema } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import {
  CSRF_COOKIE,
  isSecureCookieEnv,
  issueVendorSession,
  VENDOR_COOKIE,
} from "@/lib/security/auth";
import { getVendorAdminSecret, timingSafeEqualStr } from "@/lib/security/crypto";
import { verifyOriginHeader } from "@/lib/security/csrf";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";

export async function POST(req: NextRequest) {
  if (!verifyOriginHeader(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid request origin.");
  }

  const ip = getClientIp(req);
  const rl = await checkRateLimit(`vendor_login:${ip}`, 600, 10);
  if (!rl.allowed) {
    return apiError(429, "PIN_LOCKED", "Too many vendor login attempts.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  let expected: string;
  try {
    expected = getVendorAdminSecret();
  } catch (err) {
    return apiError(503, "VENDOR_MISCONFIGURED", (err as Error).message);
  }
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = VendorLoginSchema.safeParse(raw);
  if (!parsed.success || !timingSafeEqualStr(parsed.data.secret, expected)) {
    return apiError(401, "INVALID_VENDOR_SECRET", "Invalid vendor admin secret.");
  }

  const session = issueVendorSession();
  const secure = isSecureCookieEnv(req);
  const res = NextResponse.json({ ok: true, csrfToken: session.csrfToken });
  res.cookies.set(VENDOR_COOKIE, session.token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 4 * 3600,
  });
  res.cookies.set(CSRF_COOKIE, session.csrfToken, {
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 4 * 3600,
  });
  return res;
}
