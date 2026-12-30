import { getLifecycle } from "./lifecycle";

const DEFAULT_INTERVAL_SEC = 600; // 10 minutes (under Render's 15m idle window)
const MIN_INTERVAL_SEC = 60;
const MAX_INTERVAL_SEC = 3600;

const globalForKeepalive = globalThis as unknown as {
  __qrDineKeepaliveStarted?: boolean;
};

export interface KeepaliveConfig {
  enabled: boolean;
  url: string;
  intervalMs: number;
}

export function resolveKeepaliveConfig(env: NodeJS.ProcessEnv = process.env): KeepaliveConfig {
  const flag = env.KEEPALIVE_ENABLED?.trim().toLowerCase();
  if (flag === "false" || flag === "0") {
    return { enabled: false, url: "", intervalMs: DEFAULT_INTERVAL_SEC * 1000 };
  }

  const rawBase =
    env.KEEPALIVE_URL?.trim() ||
    env.RENDER_EXTERNAL_URL?.trim() ||
    (flag === "true" || flag === "1" ? env.APP_ORIGIN?.trim() : "");

  if (!rawBase) {
    return { enabled: false, url: "", intervalMs: DEFAULT_INTERVAL_SEC * 1000 };
  }

  let healthUrl = "";
  try {
    const parsed = new URL(rawBase);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { enabled: false, url: "", intervalMs: DEFAULT_INTERVAL_SEC * 1000 };
    }
    const basePath = parsed.pathname.endsWith("/api/health")
      ? parsed.pathname
      : `${parsed.pathname.replace(/\/$/, "")}/api/health`;
    parsed.pathname = basePath;
    parsed.search = "";
    parsed.hash = "";
    healthUrl = parsed.toString();
  } catch {
    return { enabled: false, url: "", intervalMs: DEFAULT_INTERVAL_SEC * 1000 };
  }

  const rawSec = Number(env.KEEPALIVE_INTERVAL_SEC);
  const intervalSec = Number.isFinite(rawSec)
    ? Math.max(MIN_INTERVAL_SEC, Math.min(MAX_INTERVAL_SEC, Math.floor(rawSec)))
    : DEFAULT_INTERVAL_SEC;

  return {
    enabled: true,
    url: healthUrl,
    intervalMs: intervalSec * 1000,
  };
}

export async function pingKeepaliveUrl(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const combinedSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    const res = await fetch(url, {
      method: "GET",
      cache: "no-store",
      headers: { "User-Agent": "qr-dine-keepalive/1.0" },
      signal: combinedSignal,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function startKeepaliveIfConfigured(): void {
  if (globalForKeepalive.__qrDineKeepaliveStarted) return;
  if (process.env.NODE_ENV === "test") return;

  const cfg = resolveKeepaliveConfig();
  if (!cfg.enabled || !cfg.url) return;

  globalForKeepalive.__qrDineKeepaliveStarted = true;
  const lifecycle = getLifecycle();
  const abortController = new AbortController();

  // Wait 60s after boot before first keepalive ping so server startup completes cleanly
  const initialDelay = setTimeout(() => {
    if (!lifecycle.isShuttingDown()) {
      void pingKeepaliveUrl(cfg.url, abortController.signal);
    }
  }, 60_000);
  if (typeof initialDelay.unref === "function") initialDelay.unref();

  const timer = setInterval(() => {
    if (lifecycle.isShuttingDown()) return;
    void pingKeepaliveUrl(cfg.url, abortController.signal);
  }, cfg.intervalMs);
  if (typeof timer.unref === "function") timer.unref();

  lifecycle.onShutdown(async () => {
    clearTimeout(initialDelay);
    clearInterval(timer);
    abortController.abort();
  });
}
