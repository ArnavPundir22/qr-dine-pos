"use client";

import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";

export default function ResetPinPage() {
  const params = useParams<{ slug: string }>();
  const search = useSearchParams();
  const slug = params.slug;
  const token = search.get("token") ?? "";

  const [newPin, setNewPin] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError("");
    try {
      const res = await fetch(`/api/r/${slug}/auth/reset-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPin: newPin.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(body.error?.message || "Could not reset PIN.");
        return;
      }
      setDone(true);
    } catch {
      setError("Network error. Please retry.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
    <main className="animate-enter mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8 text-start">
      <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] border-t-2 border-t-[var(--accent)] bg-[var(--bg-surface)]/95 backdrop-blur-sm p-6">
        <div className="flex items-center gap-2 text-[var(--accent)]">
          <KeyRound className="h-5 w-5" strokeWidth={1.75} />
          <span className="text-xs font-semibold uppercase tracking-wider">{slug}</span>
        </div>
        <h1 className="font-display mt-3 text-2xl font-semibold">Reset Console PIN</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          This one-time reset link expires immediately after use.
        </p>

        {done ? (
          <div className="mt-5 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-sm font-medium text-[var(--status-ready)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>PIN updated. You can now sign in with your new PIN.</span>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="new-pin"
                className="block text-xs font-semibold uppercase text-[var(--text-secondary)]"
              >
                New 4–8 Digit PIN
              </label>
              <input
                id="new-pin"
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                required
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Enter numeric PIN"
                className="font-mono-tabular mt-1.5 min-h-[48px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-base"
              />
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]">
                <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={pending || !token}
              className="press-feedback flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
            >
              {pending && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />}
              <span>{pending ? "Saving PIN..." : "Set New PIN"}</span>
            </button>
          </form>
        )}
      </div>
    </main>
    </div>
  );
}
