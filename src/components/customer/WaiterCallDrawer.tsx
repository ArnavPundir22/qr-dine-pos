"use client";

import { AlertCircle, Bell, CheckCheck, CheckCircle2, Clock, Droplets, Loader2, Receipt, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { playBellChime, unlockShiftAudio } from "@/lib/client/api";
import type { TableType, WaiterRequestType } from "@/lib/domain/schemas";

interface WaiterCallDrawerProps {
  slug: string;
  tableId: string;
  tableLabel: string;
  tableType: TableType;
  sig: string;
  onClose: () => void;
}

export function WaiterCallDrawer({
  slug,
  tableId,
  tableLabel,
  tableType,
  sig,
  onClose,
}: WaiterCallDrawerProps) {
  const [selectedType, setSelectedType] = useState<WaiterRequestType>("waiter");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [cooldownSec, setCooldownSec] = useState(0);
  const [confirmedMsg, setConfirmedMsg] = useState("");
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = setInterval(() => setCooldownSec((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldownSec]);

  const actions: { id: WaiterRequestType; label: string; Icon: typeof Bell }[] = [
    { id: "waiter", label: tableType === "room" ? "Call Room Attendant" : "Call Waiter", Icon: Bell },
    { id: "water", label: "Water & Cutlery", Icon: Droplets },
    { id: "bill", label: "Request Bill", Icon: Receipt },
    {
      id: "clean",
      label: tableType === "room" ? "Room Cleanup" : "Clear Table",
      Icon: CheckCheck,
    },
  ];

  async function sendCall() {
    setPending(true);
    setError("");
    setConfirmedMsg("");
    try {
      const res = await fetch(`/api/r/${slug}/waiter-calls`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          tableId,
          sig,
          requestType: selectedType,
          note: note.trim(),
        }),
      });
      const data = (await res.json()) as {
        callId?: string;
        cooldownSec?: number;
        error?: { code?: string; message?: string; retryAfterSec?: number };
      };
      if (!res.ok) {
        if (data.error?.retryAfterSec) setCooldownSec(data.error.retryAfterSec);
        setError(data.error?.message || "Could not notify staff. Please try again.");
        return;
      }
      unlockShiftAudio();
      playBellChime("user_call", "customer");
      setConfirmedMsg(`Request ${data.callId} sent to floor staff.`);
      setCooldownSec(data.cooldownSec ?? 60);
      setNote("");
      setIdemKey(crypto.randomUUID());
    } catch {
      setError("Network connection interrupted. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="waiter-dialog-title"
      onClick={onClose}
    >
      <div
        className="animate-sheet max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2
              id="waiter-dialog-title"
              className="font-display text-xl font-semibold text-[var(--text-primary)]"
            >
              Staff Assistance
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">{tableLabel}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close staff assistance drawer"
            className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          {actions.map(({ id, label, Icon }) => {
            const active = selectedType === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSelectedType(id)}
                className={`press-feedback flex min-h-[56px] items-center gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2.5 text-start text-sm font-medium ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-secondary)]"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"}`}
                  strokeWidth={1.75}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-4">
          <label
            htmlFor="waiter-call-note"
            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            Note for Staff (Optional)
          </label>
          <input
            id="waiter-call-note"
            type="text"
            maxLength={120}
            enterKeyHint="send"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Extra napkins, baby chair, card machine"
            className="mt-1.5 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm text-[var(--text-primary)]"
          />
        </div>

        {confirmedMsg && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-xs font-medium text-[var(--status-ready)]"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>{confirmedMsg}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
            <div className="flex-1">
              <p>{error}</p>
              {cooldownSec === 0 && (
                <button
                  type="button"
                  onClick={sendCall}
                  className="mt-1.5 font-semibold underline"
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        )}

        <div className="mt-5">
          <button
            type="button"
            disabled={pending || cooldownSec > 0}
            onClick={sendCall}
            className="press-feedback flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
          >
            {pending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                <span>Notifying staff...</span>
              </>
            ) : cooldownSec > 0 ? (
              <>
                <Clock className="h-4 w-4" strokeWidth={1.75} />
                <span>Staff notified ({cooldownSec}s cooldown)</span>
              </>
            ) : (
              <>
                <Bell className="h-4 w-4" strokeWidth={1.75} />
                <span>Send Request</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
