"use client";

export function readCsrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith("qr_csrf="));
  return match ? decodeURIComponent(match.split("=")[1] ?? "") : "";
}

export async function refreshStaffSession(slug: string): Promise<boolean> {
  return runCoordinatedRefresh(slug);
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

export type NotificationSoundKind =
  | "order"
  | "call"
  | "waiter_call"
  | "waiter_order"
  | "waiter_ready"
  | "kitchen_ticket"
  | "kitchen_bump"
  | "user_order_placed"
  | "user_preparing"
  | "user_ready"
  | "user_paid"
  | "user_call"
  | "user_alert"
  | "admin_order"
  | "admin_alert"
  | "action_ok";

interface SoundNoteSpec {
  offset: number;
  freq: number;
  duration: number;
  peak: number;
  wave?: OscillatorType;
  harmonicRatio?: number;
  harmonicGain?: number;
}

export const SOUND_PROFILES: Record<NotificationSoundKind, SoundNoteSpec[]> = {
  // Waiter Floor Panel: loud hotel service bell (calls), pass pickup bell (ready), order ding
  waiter_call: [
    { offset: 0, freq: 659.25, duration: 0.45, peak: 0.68, wave: "triangle", harmonicRatio: 2.76, harmonicGain: 0.42 },
    { offset: 0.08, freq: 987.77, duration: 0.48, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
    { offset: 0.24, freq: 659.25, duration: 0.48, peak: 0.68, wave: "triangle", harmonicRatio: 2.76, harmonicGain: 0.42 },
    { offset: 0.32, freq: 987.77, duration: 0.56, peak: 0.66, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.35 },
  ],
  waiter_ready: [
    { offset: 0, freq: 880, duration: 0.28, peak: 0.62, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.35 },
    { offset: 0.11, freq: 1108.73, duration: 0.28, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.35 },
    { offset: 0.22, freq: 1318.51, duration: 0.52, peak: 0.7, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.38 },
  ],
  waiter_order: [
    { offset: 0, freq: 783.99, duration: 0.26, peak: 0.58, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.28 },
    { offset: 0.14, freq: 1174.66, duration: 0.44, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
  ],

  // Kitchen Display Panel: punchy dual-bell cut-through chimes for loud kitchens
  kitchen_ticket: [
    { offset: 0, freq: 587.33, duration: 0.24, peak: 0.7, wave: "triangle", harmonicRatio: 1.5, harmonicGain: 0.45 },
    { offset: 0.02, freq: 880, duration: 0.3, peak: 0.66, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.35 },
    { offset: 0.18, freq: 1174.66, duration: 0.34, peak: 0.74, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.38 },
    { offset: 0.38, freq: 1174.66, duration: 0.5, peak: 0.74, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.38 },
  ],
  kitchen_bump: [
    { offset: 0, freq: 880, duration: 0.22, peak: 0.48, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.28 },
    { offset: 0.08, freq: 1318.51, duration: 0.32, peak: 0.52, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.26 },
  ],

  // Customer / User Menu & Live Order Tracker Panel: clear friendly mobile alerts
  user_order_placed: [
    { offset: 0, freq: 523.25, duration: 0.24, peak: 0.52, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.24 },
    { offset: 0.1, freq: 659.25, duration: 0.26, peak: 0.54, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.24 },
    { offset: 0.2, freq: 783.99, duration: 0.44, peak: 0.58, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.28 },
  ],
  user_preparing: [
    { offset: 0, freq: 659.25, duration: 0.26, peak: 0.52, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.25 },
    { offset: 0.13, freq: 830.61, duration: 0.42, peak: 0.56, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.28 },
  ],
  user_ready: [
    { offset: 0, freq: 523.25, duration: 0.22, peak: 0.62, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
    { offset: 0.1, freq: 659.25, duration: 0.22, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
    { offset: 0.2, freq: 783.99, duration: 0.26, peak: 0.66, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.34 },
    { offset: 0.31, freq: 1046.5, duration: 0.58, peak: 0.72, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.38 },
  ],
  user_paid: [
    { offset: 0, freq: 783.99, duration: 0.2, peak: 0.52, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.26 },
    { offset: 0.09, freq: 987.77, duration: 0.22, peak: 0.54, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.28 },
    { offset: 0.18, freq: 1174.66, duration: 0.46, peak: 0.6, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.3 },
  ],
  user_call: [
    { offset: 0, freq: 987.77, duration: 0.42, peak: 0.52, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.3 },
  ],
  user_alert: [
    { offset: 0, freq: 880, duration: 0.24, peak: 0.6, wave: "triangle", harmonicRatio: 1.5, harmonicGain: 0.3 },
    { offset: 0.16, freq: 659.25, duration: 0.44, peak: 0.6, wave: "triangle", harmonicRatio: 1.5, harmonicGain: 0.3 },
  ],

  // Admin Studio Panel
  admin_order: [
    { offset: 0, freq: 698.46, duration: 0.24, peak: 0.54, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.26 },
    { offset: 0.13, freq: 1046.5, duration: 0.4, peak: 0.58, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.28 },
  ],
  admin_alert: [
    { offset: 0, freq: 880, duration: 0.2, peak: 0.62, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
    { offset: 0.14, freq: 659.25, duration: 0.2, peak: 0.58, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.3 },
    { offset: 0.28, freq: 987.77, duration: 0.44, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.34 },
  ],

  // Tactile settle/ack confirmation feedback
  action_ok: [
    { offset: 0, freq: 1046.5, duration: 0.14, peak: 0.34, wave: "sine", harmonicRatio: 2.0, harmonicGain: 0.18 },
  ],

  // Backward-compatible defaults
  order: [
    { offset: 0, freq: 783.99, duration: 0.26, peak: 0.58, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.28 },
    { offset: 0.14, freq: 1174.66, duration: 0.44, peak: 0.64, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.32 },
  ],
  call: [
    { offset: 0, freq: 659.25, duration: 0.45, peak: 0.68, wave: "triangle", harmonicRatio: 2.76, harmonicGain: 0.42 },
    { offset: 0.24, freq: 987.77, duration: 0.52, peak: 0.66, wave: "triangle", harmonicRatio: 2.0, harmonicGain: 0.35 },
  ],
};

let sharedAudioCtx: AudioContext | null = null;
let sharedCompressor: DynamicsCompressorNode | null = null;
let sharedMasterGain: GainNode | null = null;

function ensureAudioNodes(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
      sharedCompressor = sharedAudioCtx.createDynamicsCompressor();
      sharedCompressor.threshold.setValueAtTime(-16, sharedAudioCtx.currentTime);
      sharedCompressor.knee.setValueAtTime(12, sharedAudioCtx.currentTime);
      sharedCompressor.ratio.setValueAtTime(8, sharedAudioCtx.currentTime);
      sharedCompressor.attack.setValueAtTime(0.002, sharedAudioCtx.currentTime);
      sharedCompressor.release.setValueAtTime(0.18, sharedAudioCtx.currentTime);

      sharedMasterGain = sharedAudioCtx.createGain();
      sharedMasterGain.gain.setValueAtTime(0.95, sharedAudioCtx.currentTime);
      sharedCompressor.connect(sharedMasterGain);
      sharedMasterGain.connect(sharedAudioCtx.destination);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isAudioMuted(panelKey?: string): boolean {
  if (typeof window === "undefined" || !panelKey) return false;
  try {
    return localStorage.getItem(`qrdine:muted:${panelKey}`) === "1";
  } catch {
    return false;
  }
}

export function setAudioMuted(muted: boolean, panelKey?: string): void {
  if (typeof window !== "undefined" && panelKey) {
    try {
      if (muted) localStorage.setItem(`qrdine:muted:${panelKey}`, "1");
      else localStorage.removeItem(`qrdine:muted:${panelKey}`);
    } catch {
      // Ignore storage failures
    }
  }
}

export function isAudioUnlocked(): boolean {
  return Boolean(sharedAudioCtx && sharedAudioCtx.state === "running");
}

export function unlockShiftAudio(): boolean {
  const ctx = ensureAudioNodes();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
    return true;
  } catch {
    return false;
  }
}

export function bindAutoAudioUnlock(
  panelKey: string,
  onStatus: (active: boolean, muted: boolean) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const muted = isAudioMuted(panelKey);
  if (muted) {
    onStatus(false, true);
    return () => {};
  }

  const sync = () => {
    const active = unlockShiftAudio();
    onStatus(active && !isAudioMuted(panelKey), isAudioMuted(panelKey));
  };

  if (isAudioUnlocked()) {
    onStatus(true, false);
  }

  const onGesture = () => sync();
  window.addEventListener("pointerdown", onGesture, { once: true, passive: true });
  window.addEventListener("keydown", onGesture, { once: true, passive: true });
  return () => {
    window.removeEventListener("pointerdown", onGesture);
    window.removeEventListener("keydown", onGesture);
  };
}

export function playBellChime(
  kind: NotificationSoundKind = "order",
  panelKey?: string,
): boolean {
  if (panelKey && isAudioMuted(panelKey)) return false;
  const ctx = ensureAudioNodes();
  if (!ctx || !sharedCompressor) return false;

  const emit = () => {
    try {
      const notes = SOUND_PROFILES[kind] ?? SOUND_PROFILES.order;
      const now = ctx.currentTime + 0.01;
      for (const n of notes) {
        const start = now + n.offset;
        const end = start + n.duration;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = n.wave ?? "triangle";
        osc.frequency.setValueAtTime(n.freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(n.peak, start + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        osc.connect(gain);
        gain.connect(sharedCompressor!);
        osc.start(start);
        osc.stop(end + 0.02);

        if (n.harmonicRatio && n.harmonicGain) {
          const harm = ctx.createOscillator();
          const harmGain = ctx.createGain();
          harm.type = "sine";
          harm.frequency.setValueAtTime(n.freq * n.harmonicRatio, start);
          harmGain.gain.setValueAtTime(0.001, start);
          harmGain.gain.exponentialRampToValueAtTime(n.peak * n.harmonicGain, start + 0.01);
          harmGain.gain.exponentialRampToValueAtTime(0.0001, start + n.duration * 0.72);
          harm.connect(harmGain);
          harmGain.connect(sharedCompressor!);
          harm.start(start);
          harm.stop(start + n.duration * 0.75);
        }
      }
    } catch {
      // Ignore audio synth failures
    }
  };

  if (ctx.state === "running") {
    emit();
    return true;
  }
  if (ctx.state === "suspended") {
    void ctx.resume().then(() => {
      if (ctx.state === "running") emit();
    }).catch(() => {});
  }
  return false;
}
