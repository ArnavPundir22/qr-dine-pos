import { NextResponse, type NextRequest } from "next/server";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);
const SAFE_HOST_HEADER =
  /^[a-zA-Z0-9.-]+(:\d{1,5})?$|^\[[0-9a-fA-F:]+\](:\d{1,5})?$/;

/** Resolve external public origin behind reverse proxies (e.g. Render) with APP_ORIGIN fallback. */
export function getPublicOrigin(
  req: NextRequest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.APP_ORIGIN?.trim() || env.RENDER_EXTERNAL_URL?.trim();
  let configuredOrigin = "";
  let configuredIsPublic = false;

  if (configured) {
    try {
      const parsed = new URL(configured);
      configuredOrigin = parsed.origin;
      configuredIsPublic = !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      // Ignore malformed configured origin
    }
  }

  const rawHost =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim() ||
    "";

  if (rawHost && SAFE_HOST_HEADER.test(rawHost)) {
    const hostnameOnly = rawHost.replace(/:\d+$/, "").toLowerCase();
    const rawIsPublic = !LOOPBACK_HOSTS.has(hostnameOnly);
    const xfProto = req.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const proto =
      xfProto === "https" || xfProto === "http"
        ? xfProto
        : configuredOrigin.startsWith("https://")
          ? "https"
          : req.nextUrl.protocol.replace(":", "") || "http";

    if (rawIsPublic || !configuredIsPublic) {
      return `${proto}://${rawHost}`;
    }
  }

  if (configuredOrigin) return configuredOrigin;
  return req.nextUrl.origin;
}

export function apiError(
  status: number,
  code: string,
  message: string,
  extra?: { retryAfterSec?: number; details?: unknown },
): NextResponse {
  const headers: Record<string, string> = {};
  if (extra?.retryAfterSec) {
    headers["Retry-After"] = String(extra.retryAfterSec);
  }
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(extra?.retryAfterSec ? { retryAfterSec: extra.retryAfterSec } : {}),
        ...(extra?.details ? { details: extra.details } : {}),
      },
    },
    { status, headers },
  );
}
