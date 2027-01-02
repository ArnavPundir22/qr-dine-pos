"use client";

import { AlertCircle, KeyRound, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { unlockShiftAudio } from "@/lib/client/api";
import type { StaffRole } from "@/lib/domain/schemas";

interface InlinePinGateProps {
  slug: string;
  role: StaffRole;
  title: string;
  subtitle: string;
  onSuccess: () => void;
}

export function InlinePinGate({
  slug,
  role,
  title,
  subtitle,
  onSuccess,
}: InlinePinGateProps) {
  const [pin, setPin] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!pin.trim()) return;
    unlockShiftAudio();
    setPending(true);
    setError("");
    try {
      const res = await fetch(`/api/r/${slug}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ role, pin: pin.trim() }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message || "PIN verification failed.");
        return;
      }
      onSuccess();
    } catch {
      setError("Network error while verifying PIN. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="bg-editorial-lounge min-h-dvh">
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8 animate-fade-rise">
        <div className="border-t-2 border-[var(--accent)] bg-[var(--bg-surface-glass)] backdrop-blur-md p-6 shadow-[var(--shadow-subtle)] rounded-[var(--radius-md)] border-x border-b border-[var(--border-subtle)] text-start">
        <div className="flex items-center gap-2.5 text-[var(--accent)]">
          <KeyRound className="h-5 w-5" strokeWidth={1.75} />
          <span className="text-xs font-semibold uppercase tracking-wider">{slug}</span>
        </div>

        <h1 className="font-display mt-3 text-2xl font-semibold text-[var(--text-primary)]">
          {title}
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">{subtitle}</p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="staff-pin-input"
              className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              Role PIN
            </label>
            <input
              id="staff-pin-input"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              enterKeyHint="go"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter 4–8 digit PIN"
              required
              className="font-mono-tabular mt-1.5 block min-h-[48px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3.5 text-base tracking-widest text-[var(--text-primary)]"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={pending || !pin.trim()}
            className="press-feedback flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
          >
            {pending && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />}
            <span>{pending ? "Verifying PIN..." : "Unlock Console"}</span>
          </button>
        </form>
      </div>
      </main>
    </div>
  );
}
