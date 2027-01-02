import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStore } from "@/lib/runtime";
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  decodeRefreshToken,
  issueAccessToken,
  issueRefreshToken,
  isSecureCookieEnv,
  REFRESH_COOKIE,
} from "@/lib/security/auth";
import { randomHex } from "@/lib/security/crypto";
import { verifyOriginHeader } from "@/lib/security/csrf";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyOriginHeader(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid request origin.");
  }

  const { slug } = await context.params;
  const rawRefresh = req.cookies.get(REFRESH_COOKIE)?.value;
  const decoded = decodeRefreshToken(rawRefresh);
  if (!decoded) {
    return apiError(401, "AUTH_REQUIRED", "Missing or invalid refresh token.");
  }

  const rotated = await getStore().rotateToken(decoded.familyId, decoded.generation);
  if (!rotated.ok) {
    const res = apiError(
      401,
      rotated.reason === "reused" ? "TOKEN_REVOKED" : "TOKEN_EXPIRED",
      rotated.reason === "reused"
        ? "Refresh token reuse detected. Session revoked; please sign in again."
        : "Session expired. Please enter your PIN.",
    );
    res.cookies.delete(ACCESS_COOKIE);
    res.cookies.set(REFRESH_COOKIE, "", { path: `/api/r/${slug}/auth`, maxAge: 0 });
    return res;
  }

  if (rotated.record.slug !== slug) {
    return apiError(403, "TENANT_MISMATCH", "Session does not belong to this venue.");
  }

  const newAccess = issueAccessToken(
    {
      sub: "staff",
      slug: rotated.record.slug,
      role: rotated.record.role,
      familyId: rotated.record.familyId,
    },
    900,
  );
  const newRefresh = issueRefreshToken(rotated.record.familyId, rotated.record.generation);
  const csrfToken = randomHex(24);
  const secure = isSecureCookieEnv(req);

  const res = NextResponse.json({
    ok: true,
    role: rotated.record.role,
    csrfToken,
  });

  res.cookies.set(ACCESS_COOKIE, newAccess, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 900,
  });
  res.cookies.set(REFRESH_COOKIE, newRefresh, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: `/api/r/${slug}/auth`,
    maxAge: 12 * 3600,
  });
  res.cookies.set(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 12 * 3600,
  });

  return res;
}
