import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import type { StaffRole, VenueConfig } from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import { hmacSha256Hex, randomHex, timingSafeEqualStr, verifyPin } from "./crypto";

export const ACCESS_COOKIE = "qr_access";
export const REFRESH_COOKIE = "qr_refresh";
export const CSRF_COOKIE = "qr_csrf";
export const VENDOR_COOKIE = "qr_vendor_session";

function getAuthSecret(): string {
  return process.env.AUTH_JWT_SECRET?.trim() || "dev-only-jwt-secret-change-in-production-32bytes";
}

export interface AccessSession {
  sub: "staff" | "vendor";
  slug: string;
  role: StaffRole | "vendor";
  familyId: string;
  exp: number;
}

function encodeSignedToken(payload: object): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacSha256Hex(getAuthSecret(), b64);
  return `${b64}.${sig}`;
}

function decodeSignedToken<T>(token: string): T | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [b64, sig] = parts as [string, string];
  const expected = hmacSha256Hex(getAuthSecret(), b64);
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function issueAccessToken(session: Omit<AccessSession, "exp">, ttlSec = 900): string {
  return encodeSignedToken({
    ...session,
    exp: Date.now() + ttlSec * 1000,
  });
}

export function verifyAccessToken(token: string | undefined): AccessSession | null {
  if (!token) return null;
  const decoded = decodeSignedToken<AccessSession>(token);
  if (!decoded || Date.now() > decoded.exp) return null;
  return decoded;
}

export function issueRefreshToken(familyId: string, generation: number): string {
  return encodeSignedToken({ familyId, generation });
}

export function decodeRefreshToken(
  token: string | undefined,
): { familyId: string; generation: number } | null {
  if (!token) return null;
  return decodeSignedToken<{ familyId: string; generation: number }>(token);
}

export async function createStaffSession(slug: string, role: StaffRole): Promise<{
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  familyId: string;
}> {
  const familyId = randomHex(16);
  const csrfToken = randomHex(24);
  await getStore().saveTokenFamily({
    familyId,
    slug,
    role,
    generation: 1,
    revoked: false,
    expiresAt: Date.now() + 12 * 3600 * 1000,
  });

  return {
    familyId,
    accessToken: issueAccessToken({ sub: "staff", slug, role, familyId }, 900),
    refreshToken: issueRefreshToken(familyId, 1),
    csrfToken,
  };
}

export function verifyRolePin(config: VenueConfig, role: StaffRole, pin: string): boolean {
  const hash =
    role === "admin"
      ? config.adminPinHash
      : role === "kitchen"
        ? config.kitchenPinHash
        : config.staffPinHash;
  return verifyPin(pin, hash);
}

export function isRoleAuthorized(
  session: AccessSession | null,
  slug: string,
  allowed: StaffRole[],
): boolean {
  if (!session || session.sub !== "staff" || session.slug !== slug) return false;
  if (session.role === "admin") return true;
  return allowed.includes(session.role as StaffRole);
}

export function getStaffSessionFromRequest(req: NextRequest, slug: string): AccessSession | null {
  const token = req.cookies.get(ACCESS_COOKIE)?.value;
  const session = verifyAccessToken(token);
  if (!session || session.sub !== "staff" || session.slug !== slug) return null;
  return session;
}

export async function getStaffSessionFromCookies(slug: string): Promise<AccessSession | null> {
  const jar = await cookies();
  const session = verifyAccessToken(jar.get(ACCESS_COOKIE)?.value);
  if (!session || session.sub !== "staff" || session.slug !== slug) return null;
  return session;
}

export function verifyPrintBearer(req: NextRequest, config: VenueConfig): boolean {
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ") || !config.printAgentTokenHash) return false;
  const raw = auth.slice("Bearer ".length).trim();
  return verifyPin(raw, config.printAgentTokenHash);
}

export function issueVendorSession(): { token: string; csrfToken: string } {
  const csrfToken = randomHex(24);
  const token = issueAccessToken(
    { sub: "vendor", slug: "__vendor__", role: "vendor", familyId: randomHex(8) },
    4 * 3600,
  );
  return { token, csrfToken };
}

export function getVendorSessionFromRequest(req: NextRequest): AccessSession | null {
  const token = req.cookies.get(VENDOR_COOKIE)?.value;
  const session = verifyAccessToken(token);
  if (!session || session.sub !== "vendor") return null;
  return session;
}

export function isSecureCookieEnv(req?: NextRequest): boolean {
  if ((process.env.APP_ORIGIN ?? "").startsWith("https://")) return true;
  if (process.env.FORCE_HTTPS === "true") return true;
  if (req?.headers.get("x-forwarded-proto") === "https") return true;
  if (req?.url.startsWith("https://")) return true;
  return false;
}
