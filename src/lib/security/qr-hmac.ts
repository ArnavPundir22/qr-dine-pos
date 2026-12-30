import { hmacSha256Hex, timingSafeEqualStr } from "./crypto";

function getTrackerSecret(): string {
  return process.env.AUTH_JWT_SECRET?.trim() || "dev-only-jwt-secret-change-in-production-32bytes";
}

export function signTableQr(
  qrSecret: string,
  slug: string,
  tableId: string,
  qrVersion: number,
): string {
  const full = hmacSha256Hex(qrSecret, `${slug}:${tableId}:${qrVersion}`);
  return full.slice(0, 32);
}

export function verifyTableQr(
  qrSecret: string,
  slug: string,
  tableId: string,
  qrVersion: number,
  sig: string,
): boolean {
  if (!qrSecret || !sig) return false;
  const expected = signTableQr(qrSecret, slug, tableId, qrVersion);
  return timingSafeEqualStr(sig.trim().toLowerCase(), expected);
}

export function signTrackerToken(orderId: string, slug: string): string {
  return hmacSha256Hex(getTrackerSecret(), `tracker:${slug}:${orderId}`).slice(0, 32);
}

export function verifyTrackerToken(orderId: string, slug: string, token: string): boolean {
  if (!token) return false;
  const expected = signTrackerToken(orderId, slug);
  return timingSafeEqualStr(token.trim().toLowerCase(), expected);
}
