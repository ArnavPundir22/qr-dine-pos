import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStore } from "@/lib/runtime";
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  getStaffSessionFromRequest,
  REFRESH_COOKIE,
} from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (session) {
    await getStore().revokeTokenFamily(session.familyId);
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ACCESS_COOKIE);
  res.cookies.set(REFRESH_COOKIE, "", { path: `/api/r/${slug}/auth`, maxAge: 0 });
  res.cookies.delete(CSRF_COOKIE);
  return res;
}
