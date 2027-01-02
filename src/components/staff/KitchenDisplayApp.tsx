"use client";

import {
  AlertCircle,
  BellRing,
  Check,
  ChefHat,
  Clock,
  LogOut,
  Printer,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelErrorBoundary } from "@/components/ErrorBoundary";
import { InlinePinGate } from "@/components/staff/InlinePinGate";
import {
  bindAutoAudioUnlock,
  playBellChime,
  refreshStaffSession,
  setAudioMuted,
  staffFetch,
  unlockShiftAudio,
} from "@/lib/client/api";
import type { OrderRecord, OrderStatus } from "@/lib/domain/schemas";

interface SnapshotResp {
  venue: { slug: string; name: string; currencySymbol: string };
  orders: OrderRecord[];
  dlqCount: number;
}

export function KitchenDisplayApp({
  slug,
  initiallyAuthenticated,
}: {
  slug: string;
  initiallyAuthenticated: boolean;
}) {
  const [authed, setAuthed] = useState(initiallyAuthenticated);
  const [snapshot, setSnapshot] = useState<SnapshotResp | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const [sseOnline, setSseOnline] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [kotPrintOrder, setKotPrintOrder] = useState<OrderRecord | null>(null);
  const [showTally, setShowTally] = useState(true);
  const [mobileStage, setMobileStage] = useState<OrderStatus>("pending");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const orderStatusMapRef = useRef<Record<string, string>>({});
  const lastErrRefreshRef = useRef(0);

  const loadSnapshot = useCallback(async () => {
    const res = await staffFetch(slug, `/api/r/${slug}/staff/snapshot`);
    if (res.status === 401) {
      setAuthed(false);
      return;
    }
    if (res.ok) {
      const snap = (await res.json()) as SnapshotResp;
      for (const o of snap.orders) {
        orderStatusMapRef.current[o.orderId] = o.status;
      }
      setSnapshot(snap);
    }
  }, [slug]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!authed) return;
    void loadSnapshot();
    const unbindAudio = bindAutoAudioUnlock("kitchen", (active, muted) => {
      setSoundEnabled(active);
      setSoundMuted(muted);
    });
    const es = new EventSource(`/api/r/${slug}/staff/stream`, { withCredentials: true });
    es.onopen = () => {
      setSseOnline(true);
      void loadSnapshot();
    };
    es.onerror = () => {
      setSseOnline(false);
      const now = Date.now();
      if (now - lastErrRefreshRef.current > 12_000) {
        lastErrRefreshRef.current = now;
        void refreshStaffSession(slug).then((ok) => {
          if (ok) setSseEpoch((k) => k + 1);
        });
      }
    };

    es.addEventListener("order.created", (e: MessageEvent) => {
      const order = JSON.parse(e.data) as OrderRecord;
      orderStatusMapRef.current[order.orderId] = order.status;
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              orders: [order, ...prev.orders.filter((o) => o.orderId !== order.orderId)],
            }
          : prev,
      );
      if (order.status !== "awaiting_payment") {
        playBellChime("kitchen_ticket", "kitchen");
      }
    });

    es.addEventListener("order.updated", (e: MessageEvent) => {
      const order = JSON.parse(e.data) as OrderRecord;
      const prevStatus = orderStatusMapRef.current[order.orderId];
      orderStatusMapRef.current[order.orderId] = order.status;
      setSnapshot((prev) =>
        prev
          ? { ...prev, orders: prev.orders.map((o) => (o.orderId === order.orderId ? order : o)) }
          : prev,
      );
      if (prevStatus === "awaiting_payment" && order.status === "pending") {
        playBellChime("kitchen_ticket", "kitchen");
      }
    });

    // Keep 15-minute access cookie fresh throughout long kitchen shifts
    const refreshTimer = setInterval(() => {
      void refreshStaffSession(slug);
    }, 12 * 60_000);

    return () => {
      clearInterval(refreshTimer);
      es.close();
      unbindAudio();
    };
  }, [authed, loadSnapshot, slug, sseEpoch]);

  async function enableShift() {
    if (soundEnabled && !soundMuted) {
      setAudioMuted(true, "kitchen");
      setSoundMuted(true);
      setSoundEnabled(false);
      return;
    }
    setAudioMuted(false, "kitchen");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) playBellChime("kitchen_ticket", "kitchen");
    try {
      const wl = (
        navigator as unknown as {
          wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> };
        }
      ).wakeLock;
      if (wl) wakeLockRef.current = await wl.request("screen");
    } catch {
      // Optional
    }
  }

  function testKitchenBell() {
    setAudioMuted(false, "kitchen");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) playBellChime("kitchen_ticket", "kitchen");
  }

  async function transitionOrder(orderId: string, nextStatus: OrderStatus) {
    setBusyId(orderId);
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/staff/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        const updated = (await res.json()) as OrderRecord;
        orderStatusMapRef.current[orderId] = updated.status;
        setSnapshot((prev) =>
          prev
            ? { ...prev, orders: prev.orders.map((o) => (o.orderId === orderId ? updated : o)) }
            : prev,
        );
        playBellChime(nextStatus === "ready" ? "kitchen_bump" : "action_ok", "kitchen");
      }
    } finally {
      setBusyId(null);
    }
  }

  async function printKot(order: OrderRecord) {
    setKotPrintOrder(order);
    const ackRes = await staffFetch(slug, `/api/r/${slug}/staff/orders/${order.orderId}/kot-ack`, {
      method: "POST",
    });
    if (ackRes.ok) {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              orders: prev.orders.map((o) =>
                o.orderId === order.orderId ? { ...o, kotPrinted: true } : o,
              ),
            }
          : prev,
      );
    }
    setTimeout(() => window.print(), 80);
  }

  async function logout() {
    await staffFetch(slug, `/api/r/${slug}/auth/logout`, { method: "POST" });
    setAuthed(false);
    setSnapshot(null);
  }

  const orders = useMemo(() => snapshot?.orders ?? [], [snapshot?.orders]);

  // All-day / active prep item tally across Pending + Preparing queues
  const prepTally = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of orders) {
      if (o.status !== "pending" && o.status !== "preparing") continue;
      for (const line of o.items) {
        const modStr =
          line.modifiers.length > 0 ? ` (${line.modifiers.map((m) => m.label).join(", ")})` : "";
        const label = `${line.name}${modStr}`;
        counts.set(label, (counts.get(label) ?? 0) + line.qty);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [orders]);

  if (!authed) {
    return (
      <InlinePinGate
        slug={slug}
        role="kitchen"
        title="Kitchen Display System"
        subtitle="Enter kitchen PIN to view live prep queue and print KOT tickets."
        onSuccess={() => setAuthed(true)}
      />
    );
  }

  const columns: {
    status: OrderStatus;
    title: string;
    nextAction?: { label: string; to: OrderStatus; btnClass: string };
  }[] = [
    {
      status: "pending",
      title: "Pending",
      nextAction: {
        label: "Start Preparing",
        to: "preparing",
        btnClass: "bg-[var(--status-preparing)] text-[#0C0A09]",
      },
    },
    {
      status: "preparing",
      title: "Preparing",
      nextAction: {
        label: "Mark Ready",
        to: "ready",
        btnClass: "bg-[var(--status-ready)] text-[#0C0A09]",
      },
    },
    {
      status: "ready",
      title: "Ready for Pickup",
    },
  ];

  return (
    <div className="bg-hospitality-kitchen min-h-dvh">
      <div className="no-print">
        <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md">
          <div className="mx-auto max-w-6xl space-y-2.5 px-4 py-3 text-start">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <ChefHat className="h-5 w-5 shrink-0 text-[var(--accent)] sm:h-6 sm:w-6" strokeWidth={1.75} />
                <div className="min-w-0">
                  <h1 className="font-display truncate text-lg font-semibold text-[var(--text-primary)] sm:text-xl">
                    {snapshot?.venue.name || slug} — Kitchen Queue
                  </h1>
                  <p
                    className={`text-xs font-semibold ${
                      sseOnline ? "text-[var(--status-ready)]" : "text-[var(--status-pending)]"
                    }`}
                  >
                    {sseOnline ? "Live Stream Active" : "Reconnecting..."}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadSnapshot()}
                  aria-label="Refresh kitchen tickets"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={() => void logout()}
                  aria-label="Sign out"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                >
                  <LogOut className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              {prepTally.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowTally((v) => !v)}
                  className="min-h-[40px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold"
                >
                  {showTally ? "Hide Tally" : `Prep Tally (${prepTally.length})`}
                </button>
              )}

              <button
                type="button"
                onClick={() => void enableShift()}
                aria-label={soundEnabled && !soundMuted ? "Mute kitchen bell" : "Enable loud kitchen bell"}
                className={`press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border px-3 text-xs font-semibold ${
                  soundEnabled && !soundMuted
                    ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                    : "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                }`}
              >
                {soundEnabled && !soundMuted ? (
                  <>
                    <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                    <span>Bell Active</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-4 w-4" strokeWidth={1.75} />
                    <span>{soundMuted ? "Bell Muted" : "Start Shift & Bell"}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={testKitchenBell}
                title="Test loud kitchen order bell"
                aria-label="Test kitchen bell"
                className="press-feedback inline-flex min-h-[40px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              >
                <BellRing className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
                <span className="hidden sm:inline">Test Bell</span>
              </button>
            </div>
          </div>
        </header>

        {showTally && prepTally.length > 0 && (
          <section className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-start">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-1 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Prep Queue Tally:
              </span>
              {prepTally.map(([label, qty]) => (
                <span key={label} className="font-medium text-[var(--text-primary)]">
                  <strong className="font-mono-tabular text-[var(--accent)]">{qty}x</strong> {label}
                </span>
              ))}
            </div>
          </section>
        )}

        {/* Mobile Stage Switcher (< lg) */}
        <div className="mx-auto grid max-w-6xl grid-cols-3 gap-2 px-4 pt-4 lg:hidden">
          {columns.map((col) => {
            const count = orders.filter((o) => o.status === col.status).length;
            const active = mobileStage === col.status;
            return (
              <button
                key={col.status}
                type="button"
                onClick={() => setMobileStage(col.status)}
                className={`min-h-[42px] rounded-[var(--radius-sm)] border px-2 text-xs font-semibold ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                {col.title.split(" ")[0]} ({count})
              </button>
            );
          })}
        </div>

        <main className="mx-auto grid max-w-6xl gap-6 px-4 py-5 lg:grid-cols-3 lg:py-6 text-start">
          {columns.map((col) => {
            const colOrders = orders.filter((o) => o.status === col.status);
            return (
              <PanelErrorBoundary key={col.status} panelName={`Kitchen ${col.title}`}>
                <section className={mobileStage === col.status ? "block" : "hidden lg:block"}>
                  <div className="flex items-baseline justify-between border-b border-[var(--border-strong)] pb-2">
                    <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                      {col.title}
                    </h2>
                    <span className="font-mono-tabular text-sm font-semibold text-[var(--text-muted)]">
                      {colOrders.length}
                    </span>
                  </div>

                  {colOrders.length === 0 ? (
                    <p className="py-8 text-sm text-[var(--text-muted)]">No tickets in {col.title}.</p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {colOrders.map((order) => {
                        const mins = Math.max(
                          0,
                          Math.floor((nowMs - Date.parse(order.createdAt)) / 60000),
                        );
                        const urgencyBorder =
                          mins >= 20
                            ? "border-s-4 border-s-[var(--status-danger)]"
                            : mins >= 10
                              ? "border-s-4 border-s-[var(--status-pending)]"
                              : "border-s-4 border-s-[var(--border-strong)]";

                        return (
                          <article
                            key={order.orderId}
                            className={`animate-enter rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 ${urgencyBorder}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-base font-semibold text-[var(--text-primary)]">
                                  {order.tableLabel}
                                </div>
                                <div className="font-mono-tabular text-xs text-[var(--text-muted)]">
                                  {order.orderId}
                                </div>
                              </div>
                              <span
                                className={`font-mono-tabular inline-flex items-center gap-1 text-xs font-semibold ${
                                  mins >= 20
                                    ? "text-[var(--status-danger)]"
                                    : mins >= 10
                                      ? "text-[var(--status-pending)]"
                                      : "text-[var(--text-secondary)]"
                                }`}
                              >
                                <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
                                {mins}m
                              </span>
                            </div>

                            <ul className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                              {order.items.map((line, i) => (
                                <li key={`${line.id}-${i}`} className="py-2 text-sm">
                                  <div className="font-semibold text-[var(--text-primary)]">
                                    {line.qty}x {line.name}
                                  </div>
                                  {line.modifiers.length > 0 && (
                                    <div className="text-xs text-[var(--text-secondary)]">
                                      {line.modifiers.map((m) => m.label).join(", ")}
                                    </div>
                                  )}
                                  {line.note && (
                                    <div className="mt-0.5 text-xs font-semibold text-[var(--status-danger)]">
                                      Prep note: {line.note}
                                    </div>
                                  )}
                                </li>
                              ))}
                            </ul>

                            {order.orderNote && (
                              <div className="mt-2.5 flex items-start gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-pending-bg)] p-2 text-xs font-semibold text-[var(--status-pending)]">
                                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                                <span>{order.orderNote}</span>
                              </div>
                            )}

                            <div className="mt-3 flex items-center gap-2">
                              {col.nextAction && (
                                <button
                                  type="button"
                                  disabled={busyId === order.orderId}
                                  onClick={() =>
                                    void transitionOrder(order.orderId, col.nextAction!.to)
                                  }
                                  className={`press-feedback min-h-[44px] flex-1 rounded-[var(--radius-sm)] px-3 text-xs font-semibold ${col.nextAction.btnClass}`}
                                >
                                  {col.nextAction.label}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => void printKot(order)}
                                aria-label={`Print KOT for ${order.orderId}`}
                                className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                              >
                                {order.kotPrinted ? (
                                  <Check className="me-1 h-3.5 w-3.5 text-[var(--status-ready)]" strokeWidth={2} />
                                ) : (
                                  <Printer className="me-1.5 h-4 w-4" strokeWidth={1.75} />
                                )}
                                KOT
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              </PanelErrorBoundary>
            );
          })}
        </main>
      </div>

      {/* Thermal KOT Print Layout */}
      {kotPrintOrder && (
        <div className="print-only thermal-ticket">
          <div style={{ fontWeight: 700, fontSize: "14px" }}>KITCHEN ORDER TICKET</div>
          <div>{kotPrintOrder.tableLabel}</div>
          <div>{kotPrintOrder.orderId}</div>
          <div>{new Date(kotPrintOrder.createdAt).toLocaleTimeString()}</div>
          <div className="thermal-divider" />
          {kotPrintOrder.items.map((l, i) => (
            <div key={i} style={{ marginBottom: "4px" }}>
              <div style={{ fontWeight: 700 }}>
                {l.qty}x {l.name}
              </div>
              {l.modifiers.length > 0 && (
                <div> + {l.modifiers.map((m) => m.label).join(", ")}</div>
              )}
              {l.note && <div> NOTE: {l.note}</div>}
            </div>
          ))}
          {kotPrintOrder.orderNote && (
            <>
              <div className="thermal-divider" />
              <div style={{ fontWeight: 700 }}>ORDER NOTE: {kotPrintOrder.orderNote}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
