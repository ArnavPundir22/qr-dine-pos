import type { NextRequest } from "next/server";
import { CSRF_COOKIE } from "./auth";
import { timingSafeEqualStr } from "./crypto";

export function verifyOriginHeader(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const appOrigin = process.env.APP_ORIGIN?.trim();

  const checkUrl = origin || referer;
  if (!checkUrl) {
    // Allow non-browser API clients (curl/tests/print-agent) only when Origin/Referer absent
    return true;
  }

  try {
    const parsed = new URL(checkUrl);
    if (appOrigin) {
      const expected = new URL(appOrigin);
      if (parsed.origin === expected.origin) return true;
    }
    if (host && parsed.host === host) return true;
    return false;
  } catch {
    return false;
  }
}

export function verifyDoubleSubmitCsrf(req: NextRequest): boolean {
  if (!verifyOriginHeader(req)) return false;
  const headerToken = req.headers.get("x-csrf-token")?.trim() ?? "";
  const cookieToken = req.cookies.get(CSRF_COOKIE)?.value?.trim() ?? "";
  if (!headerToken || !cookieToken) return false;
  return timingSafeEqualStr(headerToken, cookieToken);
}
