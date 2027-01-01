import type { NextRequest } from "next/server";
import { getStore } from "@/lib/runtime";

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/**
 * Resolve client IP from reverse-proxy headers using TRUSTED_PROXY_HOPS from the right
 * side of X-Forwarded-For so client-prepended spoofed IPs cannot bypass rate limits.
 */
export function getClientIp(
  req: NextRequest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const hopsRaw = Number(env.TRUSTED_PROXY_HOPS);
  const trustedHops = Number.isFinite(hopsRaw) && hopsRaw >= 1 ? Math.floor(hopsRaw) : 1;

  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const chain = fwd
      .split(",")
      .map((s) => normalizeIp(s))
      .filter(Boolean);
    if (chain.length > 0) {
      const idx = Math.max(0, chain.length - trustedHops);
      return chain[idx] || "unknown";
    }
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return normalizeIp(realIp);

  return "127.0.0.1";
}

export async function checkRateLimit(key: string, windowSec: number, max: number) {
  return getStore().incrementRateLimit(key, windowSec, max);
}
