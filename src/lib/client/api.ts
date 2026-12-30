"use client";

export function readCsrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith("qr_csrf="));
  return match ? decodeURIComponent(match.split("=")[1] ?? "") : "";
}

async function runCoordinatedRefresh(slug: string): Promise<boolean> {
  const exec = async () => {
    const res = await fetch(`/api/r/${slug}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    return res.ok;
  };

  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(`qr_refresh_${slug}`, exec);
  }
  return exec();
}

export async function staffFetch(
  slug: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCsrfToken();
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }

  let res = await fetch(url, { ...init, headers, credentials: "include" });
  if (res.status === 401) {
    const refreshed = await runCoordinatedRefresh(slug);
    if (refreshed) {
      const retryHeaders = new Headers(init.headers);
      if (method !== "GET" && method !== "HEAD") {
        const nextCsrf = readCsrfToken();
        if (nextCsrf) retryHeaders.set("X-CSRF-Token", nextCsrf);
      }
      res = await fetch(url, { ...init, headers: retryHeaders, credentials: "include" });
    }
  }
  return res;
}

export async function vendorFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCsrfToken();
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }
  return fetch(url, { ...init, headers, credentials: "include" });
}

let sharedAudioCtx: AudioContext | null = null;

export function unlockShiftAudio(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }
    return true;
  } catch {
    return false;
  }
}

export function playBellChime(kind: "order" | "call" = "order"): void {
  if (!sharedAudioCtx || sharedAudioCtx.state !== "running") return;
  try {
    const now = sharedAudioCtx.currentTime;
    const freqs = kind === "order" ? [523.25, 783.99] : [659.25, 880];
    freqs.forEach((freq, idx) => {
      const osc = sharedAudioCtx!.createOscillator();
      const gain = sharedAudioCtx!.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(sharedAudioCtx!.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.36);
    });
  } catch {
    // Ignore audio play failure
  }
}
