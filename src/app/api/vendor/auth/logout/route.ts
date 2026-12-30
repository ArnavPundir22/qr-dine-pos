import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { CSRF_COOKIE, VENDOR_COOKIE } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(VENDOR_COOKIE);
  res.cookies.delete(CSRF_COOKIE);
  return res;
}
