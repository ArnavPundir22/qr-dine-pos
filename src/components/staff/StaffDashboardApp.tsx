"use client";

import Image from "next/image";
import {
  AlertCircle,
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  LogOut,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Smartphone,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from "lucide-react";
import QRCode from "qrcode";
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
import type {
  MenuItem,
  OrderRecord,
  TableRecord,
  WaiterCallRecord,
} from "@/lib/domain/schemas";

interface StaffSnapshot {
  venue: {
    slug: string;
    name: string;
    gstNumber?: string;
    currencySymbol: string;
    currencyCode?: string;
    upiVpa?: string;
    upiQrUrl?: string;
    isOpen: boolean;
  };
  role: string;
  tables: TableRecord[];
  menu: MenuItem[];
  orders: OrderRecord[];
  calls: WaiterCallRecord[];
  dlqCount: number;
}

type OrderFilter = "open" | "served" | "all";

export function StaffDashboardApp({
  slug,
  initiallyAuthenticated,
}: {
  slug: string;
  initiallyAuthenticated: boolean;
}) {
  const [authed, setAuthed] = useState(initiallyAuthenticated);
  const [snapshot, setSnapshot] = useState<StaffSnapshot | null>(null);
  const [loading, setLoading] = useState(initiallyAuthenticated);
  const [error, setError] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const [sseOnline, setSseOnline] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [syncPendingBanner, setSyncPendingBanner] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("all");
  const [orderSearch, setOrderSearch] = useState("");
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [staffName, setStaffName] = useState("Floor Staff");

  // Manual verbal order modal
  const [showManual, setShowManual] = useState(false);
  const [manualTableId, setManualTableId] = useState("");
  const [manualGuest, setManualGuest] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualCart, setManualCart] = useState<Record<string, number>>({});
  const [manualMods, setManualMods] = useState<Record<string, string[]>>({});
  const [manualCategory, setManualCategory] = useState("All");
  const [manualSearch, setManualSearch] = useState("");
  const [manualError, setManualError] = useState("");

  // Thermal bill & mobile receipt preview
  const [printOrder, setPrintOrder] = useState<OrderRecord | null>(null);
  const [billOrder, setBillOrder] = useState<OrderRecord | null>(null);
  const [billCopied, setBillCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Payment QR modal (Static & Dynamic QR both)
  const [qrOrder, setQrOrder] = useState<OrderRecord | null>(null);
  const [qrMode, setQrMode] = useState<"both" | "dynamic" | "static">("both");
  const [dynamicQrDataUrl, setDynamicQrDataUrl] = useState("");
  const [brokenStaticQrUrl, setBrokenStaticQrUrl] = useState("");
  const [qrCopied, setQrCopied] = useState(false);

  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const orderStatusMapRef = useRef<Record<string, string>>({});
  const manualTableIdRef = useRef(manualTableId);
  manualTableIdRef.current = manualTableId;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const lastErrRefreshRef = useRef(0);

  const staffUpiVpa = snapshot?.venue.upiVpa?.trim() || "";
  const staffStaticQrUrl = snapshot?.venue.upiQrUrl?.trim() || "";
  const qrUpiUri =
    qrOrder && staffUpiVpa
      ? `upi://pay?pa=${encodeURIComponent(staffUpiVpa)}&pn=${encodeURIComponent(snapshot?.venue.name || slug)}&am=${qrOrder.total.toFixed(2)}&cu=${snapshot?.venue.currencyCode || "INR"}&tr=${encodeURIComponent(qrOrder.orderId)}&tn=${encodeURIComponent(`Order ${qrOrder.orderId}`)}`
      : "";

  useEffect(() => {
    let active = true;
    if (!qrOrder || !qrUpiUri) {
      setDynamicQrDataUrl("");
      return;
    }
    void QRCode.toDataURL(qrUpiUri, {
      width: 220,
      margin: 1,
      color: { dark: "#181512", light: "#FFFFFF" },
    })
      .then((url) => {
        if (active) setDynamicQrDataUrl(url);
      })
      .catch(() => {
        if (active) setDynamicQrDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [qrOrder, qrUpiUri]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(`qrdine:staffname:${slug}`);
      if (saved) setStaffName(saved);
    } catch {
      // Ignore storage failures
    }
  }, [slug]);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/staff/snapshot`);
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        setError("Failed to refresh dashboard.");
        return;
      }
      const data = (await res.json()) as StaffSnapshot;
      for (const o of data.orders) {
        orderStatusMapRef.current[o.orderId] = o.status;
      }
      setSnapshot(data);
      const firstActive = data.tables.find((t) => t.active);
      if (firstActive && !manualTableIdRef.current) {
        setManualTableId(firstActive.tableId);
      }
    } catch {
      setError("Network error refreshing dashboard.");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  const requestWakeLock = useCallback(async () => {
    try {
      const wl = (
        navigator as unknown as {
          wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> };
        }
      ).wakeLock;
      if (wl) {
        wakeLockRef.current = await wl.request("screen");
      }
    } catch {
      // Wake lock optional
    }
  }, []);

  useEffect(() => {
    if (!authed) return;
    void loadSnapshot();
  }, [authed, loadSnapshot]);

  useEffect(() => {
    if (!authed) return;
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
      setSnapshot((prev) => {
        if (!prev) return prev;
        const exists = prev.orders.some((o) => o.orderId === order.orderId);
        return {
          ...prev,
          orders: exists
            ? prev.orders.map((o) => (o.orderId === order.orderId ? order : o))
            : [order, ...prev.orders],
        };
      });
      playBellChime("waiter_order", "waiter");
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
      if (prevStatus && prevStatus !== "ready" && order.status === "ready") {
        playBellChime("waiter_ready", "waiter");
        showStatusNotice(`${order.tableLabel} · ${order.orderId} is READY at pickup!`);
      }
    });

    es.addEventListener("call.created", (e: MessageEvent) => {
      const call = JSON.parse(e.data) as WaiterCallRecord;
      setSnapshot((prev) => {
        if (!prev) return prev;
        const exists = prev.calls.some((c) => c.callId === call.callId);
        return {
          ...prev,
          calls: exists ? prev.calls : [call, ...prev.calls],
        };
      });
      playBellChime("waiter_call", "waiter");
    });

    es.addEventListener("call.updated", (e: MessageEvent) => {
      const call = JSON.parse(e.data) as WaiterCallRecord;
      setSnapshot((prev) =>
        prev
          ? { ...prev, calls: prev.calls.map((c) => (c.callId === call.callId ? call : c)) }
          : prev,
      );
    });

    es.addEventListener("system.sync_pending", () => setSyncPendingBanner(true));

    const unbindAudio = bindAutoAudioUnlock("waiter", (active, muted) => {
      setSoundEnabled(active);
      setSoundMuted(muted);
    });

    const onVis = () => {
      if (document.visibilityState === "visible" && soundEnabledRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVis);

    const refreshTimer = setInterval(() => {
      void refreshStaffSession(slug);
    }, 12 * 60_000);

    return () => {
      clearInterval(refreshTimer);
      es.close();
      unbindAudio();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authed, loadSnapshot, requestWakeLock, slug, sseEpoch]);

  function startShiftAudio() {
    if (soundEnabled && !soundMuted) {
      setAudioMuted(true, "waiter");
      setSoundMuted(true);
      setSoundEnabled(false);
      return;
    }
    setAudioMuted(false, "waiter");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) {
      playBellChime("waiter_call", "waiter");
      showStatusNotice("Loud waiter service bells enabled.");
    }
    void requestWakeLock();
  }

  function testWaiterBell() {
    setAudioMuted(false, "waiter");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) {
      playBellChime("waiter_ready", "waiter");
      showStatusNotice("Testing loud Kitchen-Ready & Floor Bell.");
    }
    void requestWakeLock();
  }

  function showStatusNotice(msg: string) {
    setStatusMsg(msg);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => setStatusMsg(""), 5000);
  }

  async function handleCallAction(callId: string, status: "acknowledged" | "resolved") {
    setActionBusy(callId);
    setError("");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/staff/waiter-calls/${callId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, handledBy: staffName.trim() || "Floor Staff" }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        const updated = (await res.json()) as WaiterCallRecord;
        setSnapshot((prev) =>
          prev
            ? { ...prev, calls: prev.calls.map((c) => (c.callId === callId ? updated : c)) }
            : prev,
        );
        showStatusNotice(
          status === "resolved" ? "Service request resolved." : "Service request acknowledged.",
        );
        playBellChime("action_ok", "waiter");
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setError(body.error?.message || "Could not update service request.");
      }
    } catch {
      setError("Network error updating service request.");
    } finally {
      setActionBusy(null);
    }
  }

  async function updateOrder(
    orderId: string,
    patch: Record<string, unknown>,
    successNotice?: string,
  ): Promise<boolean> {
    setActionBusy(orderId);
    setError("");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/staff/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.status === 401) {
        setAuthed(false);
        return false;
      }
      if (res.ok) {
        const updated = (await res.json()) as OrderRecord;
        setSnapshot((prev) =>
          prev
            ? { ...prev, orders: prev.orders.map((o) => (o.orderId === orderId ? updated : o)) }
            : prev,
        );
        setBillOrder((cur) => (cur?.orderId === orderId ? updated : cur));
        setConfirmCancelId(null);
        orderStatusMapRef.current[updated.orderId] = updated.status;
        playBellChime("action_ok", "waiter");
        if (successNotice) showStatusNotice(successNotice);
        return true;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      setError(body.error?.message || "Failed to update order.");
      return false;
    } catch {
      setError("Network error updating order.");
      return false;
    } finally {
      setActionBusy(null);
    }
  }

  function incrementManualDish(item: MenuItem, delta: number) {
    const curQty = manualCart[item.itemId] ?? 0;
    const nextQty = Math.max(0, curQty + delta);
    setManualCart((p) => ({ ...p, [item.itemId]: nextQty }));

    // Auto-select required modifier defaults when item is first added
    if (curQty === 0 && nextQty > 0 && item.modifiers.length > 0 && !manualMods[item.itemId]) {
      const defaults: string[] = [];
      for (const g of item.modifiers) {
        if (g.required && g.options[0]) {
          defaults.push(g.options[0].id);
        }
      }
      if (defaults.length > 0) {
        setManualMods((p) => ({ ...p, [item.itemId]: defaults }));
      }
    }
  }

  function toggleManualMod(item: MenuItem, groupIdx: number, optId: string) {
    const group = item.modifiers[groupIdx];
    if (!group) return;
    setManualMods((prev) => {
      const current = prev[item.itemId] ?? [];
      const inThisGroup = group.options.map((o) => o.id);
      const otherGroupSelections = current.filter((id) => !inThisGroup.includes(id));
      const thisGroupSelected = current.filter((id) => inThisGroup.includes(id));

      if (group.maxSelect === 1) {
        if (thisGroupSelected.includes(optId) && !group.required) {
          return { ...prev, [item.itemId]: otherGroupSelections };
        }
        return { ...prev, [item.itemId]: [...otherGroupSelections, optId] };
      }

      if (thisGroupSelected.includes(optId)) {
        return {
          ...prev,
          [item.itemId]: [...otherGroupSelections, ...thisGroupSelected.filter((id) => id !== optId)],
        };
      }
      if (thisGroupSelected.length < group.maxSelect) {
        return { ...prev, [item.itemId]: [...current, optId] };
      }
      return prev;
    });
  }

  async function submitManualOrder() {
    const items = Object.entries(manualCart)
      .filter(([, qty]) => qty > 0)
      .map(([itemId, qty]) => ({
        itemId,
        qty,
        selectedModifierIds: manualMods[itemId] ?? [],
      }));
    if (items.length === 0) {
      setManualError("Select at least one dish.");
      return;
    }
    setActionBusy("manual");
    setManualError("");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/staff/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tableId: manualTableId,
          customerName: manualGuest.trim(),
          orderNote: manualNote.trim(),
          items,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setManualError(body.error?.message || "Could not create order.");
        return;
      }
      setManualCart({});
      setManualMods({});
      setManualGuest("");
      setManualNote("");
      setShowManual(false);
      await loadSnapshot();
    } finally {
      setActionBusy(null);
    }
  }

  async function logout() {
    await staffFetch(slug, `/api/r/${slug}/auth/logout`, { method: "POST" });
    setAuthed(false);
    setSnapshot(null);
  }

  const manualCategories = useMemo(() => {
    const menu = snapshot?.menu ?? [];
    const counts = new Map<string, number>();
    for (const m of menu) {
      counts.set(m.category, (counts.get(m.category) ?? 0) + 1);
    }
    return [
      { name: "All", count: menu.length },
      ...[...counts.entries()].map(([name, count]) => ({ name, count })),
    ];
  }, [snapshot?.menu]);

  const filteredManualMenu = useMemo(() => {
    const q = manualSearch.trim().toLowerCase();
    return (snapshot?.menu ?? []).filter((item) => {
      if (manualCategory !== "All" && item.category !== manualCategory) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [manualCategory, manualSearch, snapshot?.menu]);

  const activeCalls = (snapshot?.calls ?? []).filter((c) => c.status !== "resolved");
  const allOrders = useMemo(() => snapshot?.orders ?? [], [snapshot?.orders]);

  const orderCounts = useMemo(
    () => ({
      open: allOrders.filter((o) => o.status !== "served" && o.status !== "cancelled").length,
      served: allOrders.filter((o) => o.status === "served").length,
      all: allOrders.length,
    }),
    [allOrders],
  );

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return allOrders.filter((o) => {
      if (orderFilter === "open" && (o.status === "served" || o.status === "cancelled")) return false;
      if (orderFilter === "served" && o.status !== "served") return false;
      if (
        q &&
        !o.orderId.toLowerCase().includes(q) &&
        !o.tableLabel.toLowerCase().includes(q) &&
        !o.customerName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allOrders, orderFilter, orderSearch]);

  if (!authed) {
    return (
      <InlinePinGate
        slug={slug}
        role="staff"
        title="Waiter Floor Console"
        subtitle="Enter staff PIN to manage guest requests, verbal orders, and counter payments."
        onSuccess={() => setAuthed(true)}
      />
    );
  }

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
      <div className="no-print">
        <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md">
          <div className="mx-auto max-w-5xl space-y-2.5 px-4 py-3 text-start">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="font-display truncate text-lg font-semibold text-[var(--text-primary)] sm:text-xl">
                  {snapshot?.venue.name || slug} — Waiter Console
                </h1>
                <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs">
                  <span
                    className={`inline-flex items-center gap-1.5 font-semibold ${
                      sseOnline ? "text-[var(--status-ready)]" : "text-[var(--status-pending)]"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        sseOnline ? "bg-[var(--status-ready)]" : "bg-[var(--status-pending)]"
                      }`}
                    />
                    {sseOnline ? "Live Connected" : "Reconnecting..."}
                  </span>
                  {snapshot && snapshot.dlqCount > 0 && (
                    <span className="font-medium text-[var(--status-pending)]">
                      Sync Queue: {snapshot.dlqCount} pending
                    </span>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadSnapshot()}
                  aria-label="Refresh dashboard"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                >
                  <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={() => void logout()}
                  aria-label="Sign out"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                >
                  <LogOut className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:justify-end">
              <input
                type="text"
                value={staffName}
                onChange={(e) => {
                  setStaffName(e.target.value);
                  try {
                    sessionStorage.setItem(`qrdine:staffname:${slug}`, e.target.value);
                  } catch {
                    // Ignore
                  }
                }}
                aria-label="Your staff name"
                placeholder="Staff Name"
                className="min-h-[40px] min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium sm:w-32 sm:flex-none"
              />

              <button
                type="button"
                onClick={startShiftAudio}
                aria-label={soundEnabled && !soundMuted ? "Mute waiter bells" : "Enable loud waiter bells"}
                className={`press-feedback inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 text-xs font-semibold sm:px-3 ${
                  soundEnabled && !soundMuted
                    ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                    : "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                }`}
              >
                {soundEnabled && !soundMuted ? (
                  <>
                    <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                    <span className="sm:hidden">Sound</span>
                    <span className="hidden sm:inline">Sound Active</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-4 w-4" strokeWidth={1.75} />
                    <span className="sm:hidden">{soundMuted ? "Muted" : "Chime"}</span>
                    <span className="hidden sm:inline">{soundMuted ? "Sound Muted" : "Enable Chime"}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={testWaiterBell}
                title="Test loud waiter notification bell"
                aria-label="Test waiter bell"
                className="press-feedback inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              >
                <BellRing className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
                <span className="hidden sm:inline">Test</span>
              </button>

              <button
                type="button"
                onClick={() => setShowManual(true)}
                className="press-feedback inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] sm:px-3"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} />
                <span className="sm:hidden">Order</span>
                <span className="hidden sm:inline">Manual Order</span>
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-5xl space-y-6 px-4 py-5 text-start sm:space-y-8 sm:py-6">
          {statusMsg && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-xs font-medium text-[var(--status-ready)]"
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span>{statusMsg}</span>
              </span>
              <button
                type="button"
                onClick={() => setStatusMsg("")}
                aria-label="Dismiss notification"
                className="shrink-0"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>
          )}

          {syncPendingBanner && (
            <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-pending)] bg-[var(--status-pending-bg)] p-3 text-xs font-medium text-[var(--status-pending)]">
              <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>Google Sheets write queued in fallback DLQ; orders remain active here.</span>
            </div>
          )}

          {error && (
            <div className="flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]">
              <span>{error}</span>
              <button type="button" onClick={() => void loadSnapshot()} className="font-semibold underline">
                Retry
              </button>
            </div>
          )}

          {/* Section 1: Live Waiter & Room Service Calls */}
          <PanelErrorBoundary panelName="Waiter Calls">
            <section className="border-b border-[var(--border-subtle)] pb-5">
              <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                Guest Service Requests ({activeCalls.length})
              </h2>

              {activeCalls.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--text-muted)]">
                  No open table or room requests right now.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  {activeCalls.map((call) => {
                    const mins = Math.max(
                      0,
                      Math.floor((Date.now() - Date.parse(call.createdAt)) / 60000),
                    );
                    return (
                      <div
                        key={call.callId}
                        className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Bell className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
                            <span className="text-sm font-semibold text-[var(--text-primary)]">
                              {call.tableLabel}
                            </span>
                            <span className="rounded-[var(--radius-pill)] bg-[var(--status-pending-bg)] px-2 py-0.5 text-xs font-semibold uppercase text-[var(--status-pending)]">
                              {call.requestType}
                            </span>
                            <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                              {mins}m ago
                            </span>
                          </div>
                          {call.note && (
                            <p className="mt-1 text-xs text-[var(--text-secondary)]">{call.note}</p>
                          )}
                          {call.handledBy && (
                            <p className="mt-1 text-xs font-medium text-[var(--status-preparing)]">
                              Claimed by {call.handledBy}
                            </p>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                          {call.status === "open" && (
                            <button
                              type="button"
                              disabled={actionBusy === call.callId}
                              onClick={() => void handleCallAction(call.callId, "acknowledged")}
                              className="press-feedback min-h-[42px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Acknowledge
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actionBusy === call.callId}
                            onClick={() => void handleCallAction(call.callId, "resolved")}
                            className={`press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-ready)] px-3 text-xs font-semibold text-[#0C0A09] ${
                              call.status === "open" ? "" : "col-span-2 sm:col-span-1"
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={2} />
                            <span>Resolve</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </PanelErrorBoundary>

          {/* Section 2: Orders & Billing */}
          <PanelErrorBoundary panelName="Active Orders">
            <section>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                    Orders & Billing ({filteredOrders.length})
                  </h2>
                  {loading && <span className="text-xs text-[var(--text-muted)]">Syncing...</span>}
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0">
                    {(
                      [
                        { id: "all", label: `All (${orderCounts.all})` },
                        { id: "open", label: `Open (${orderCounts.open})` },
                        { id: "served", label: `Served (${orderCounts.served})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setOrderFilter(f.id)}
                        className={`min-h-[38px] shrink-0 rounded-[var(--radius-pill)] border px-3 text-xs font-semibold ${
                          orderFilter === f.id
                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <input
                    type="search"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder="Filter table, guest, or ID"
                    aria-label="Search waiter orders"
                    className="min-h-[40px] w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs sm:w-44"
                  />
                </div>
              </div>

              {filteredOrders.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--text-muted)]">
                  No orders matching current view.
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  {filteredOrders.map((order) => (
                    <article
                      key={order.orderId}
                      className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-subtle)] lg:flex-row lg:items-start lg:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular text-xs font-semibold text-[var(--text-muted)]">
                            {order.orderId}
                          </span>
                          <span className="text-sm font-semibold text-[var(--text-primary)]">
                            {order.tableLabel}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs font-semibold capitalize text-[var(--text-primary)]">
                            <Clock className="h-3 w-3" strokeWidth={1.75} />
                            {order.status.replace("_", " ")}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-semibold uppercase ${
                              order.paymentStatus === "paid"
                                ? "bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                                : "bg-[var(--status-pending-bg)] text-[var(--status-pending)]"
                            }`}
                          >
                            {order.paymentStatus === "paid" ? (
                              <CheckCircle2 className="h-3 w-3" strokeWidth={1.75} />
                            ) : (
                              <Wallet className="h-3 w-3" strokeWidth={1.75} />
                            )}
                            {order.paymentStatus === "paid"
                              ? "PAID"
                              : order.paymentMethod === "upi"
                                ? "VERIFY UPI"
                                : order.paymentStatus}
                          </span>
                          {(order.paymentMethod !== "counter" || order.paymentTxnId) && (
                            <span className="font-mono-tabular inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2 py-0.5 text-xs font-medium uppercase text-[var(--text-secondary)]">
                              {order.paymentMethod.replace("_", " ")}
                              {order.paymentMethod === "upi" && order.paymentTxnId
                                ? ` · Ref: ${order.paymentTxnId}`
                                : ""}
                            </span>
                          )}
                        </div>

                        {order.customerName && (
                          <p className="mt-1.5 text-xs font-medium text-[var(--text-primary)]">
                            {order.customerName}
                            {order.customerPhone ? ` · ${order.customerPhone}` : ""}
                          </p>
                        )}
                        <p className="mt-1 text-sm text-[var(--text-secondary)]">
                          {order.itemsSummary}
                        </p>
                        {order.orderNote && (
                          <p className="mt-1 text-xs font-medium text-[var(--status-danger)]">
                            Note: {order.orderNote}
                          </p>
                        )}
                        <p className="font-mono-tabular mt-2 text-base font-semibold text-[var(--text-primary)]">
                          {snapshot?.venue.currencySymbol}
                          {order.total.toFixed(2)}
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-3 lg:flex lg:flex-wrap lg:items-center lg:justify-end lg:border-t-0 lg:pt-0 lg:max-w-md">
                        {order.status === "awaiting_payment" && (
                          <button
                            type="button"
                            disabled={actionBusy === order.orderId}
                            onClick={() =>
                              void updateOrder(
                                order.orderId,
                                {
                                  status: "pending",
                                  paymentStatus: "paid",
                                  paymentMethod: order.paymentMethod === "upi" ? "upi" : "counter",
                                },
                                `Confirmed payment for ${order.orderId} and sent to kitchen.`,
                              )
                            }
                            className="press-feedback col-span-2 min-h-[42px] rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-contrast)] sm:w-auto"
                          >
                            {order.paymentMethod === "upi"
                              ? "Confirm UPI & Send to Kitchen"
                              : "Confirm Payment & Send to Kitchen"}
                          </button>
                        )}

                        {order.status === "ready" && (
                          <button
                            type="button"
                            disabled={actionBusy === order.orderId}
                            onClick={() =>
                              void updateOrder(
                                order.orderId,
                                { status: "served" },
                                `Marked ${order.orderId} as Served.`,
                              )
                            }
                            className="press-feedback col-span-2 min-h-[42px] rounded-[var(--radius-sm)] bg-[var(--status-ready)] px-3 text-xs font-semibold text-[#0C0A09] sm:w-auto"
                          >
                            Mark Served
                          </button>
                        )}

                        {order.paymentStatus === "unpaid" &&
                          order.status !== "cancelled" &&
                          order.status !== "awaiting_payment" && (
                          <>
                            <button
                              type="button"
                              disabled={actionBusy === order.orderId}
                              onClick={() =>
                                void updateOrder(
                                  order.orderId,
                                  {
                                    paymentStatus: "paid",
                                    paymentMethod: "cash",
                                  },
                                  `${order.orderId} marked PAID via Cash.`,
                                )
                              }
                              className="press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                              <Wallet className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>Cash</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy === order.orderId}
                              onClick={() =>
                                void updateOrder(
                                  order.orderId,
                                  {
                                    paymentStatus: "paid",
                                    paymentMethod: "card_pos",
                                  },
                                  `${order.orderId} marked PAID via Card POS.`,
                                )
                              }
                              className="press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                              <CreditCard className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>Card POS</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy === order.orderId}
                              onClick={() =>
                                void updateOrder(
                                  order.orderId,
                                  {
                                    paymentStatus: "paid",
                                    paymentMethod: "upi",
                                  },
                                  `${order.orderId} verified & marked PAID via UPI.`,
                                )
                              }
                              className={`press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-3 text-xs font-semibold ${
                                order.paymentMethod === "upi"
                                  ? "col-span-2 bg-[var(--accent)] text-[var(--accent-contrast)] sm:col-span-1"
                                  : "border border-[var(--border-strong)] bg-[var(--bg-page)] text-[var(--text-primary)] hover:border-[var(--accent)]"
                              }`}
                            >
                              <Smartphone className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>{order.paymentMethod === "upi" ? "Confirm UPI Received" : "UPI"}</span>
                            </button>
                            {(staffUpiVpa || staffStaticQrUrl) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setQrMode(
                                    staffUpiVpa && staffStaticQrUrl
                                      ? "both"
                                      : staffUpiVpa
                                        ? "dynamic"
                                        : "static",
                                  );
                                  setQrOrder(order);
                                }}
                                className="press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                              >
                                <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                                <span>Show QR</span>
                              </button>
                            )}
                          </>
                        )}

                        {order.paymentStatus === "paid" && order.status !== "cancelled" && (
                          <div className="col-span-2 flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                              Type:
                            </span>
                            {(
                              [
                                { id: "cash", label: "Cash" },
                                { id: "card_pos", label: "Card POS" },
                                { id: "upi", label: "UPI" },
                              ] as const
                            ).map((pm) => {
                              const isActive = order.paymentMethod === pm.id;
                              return (
                                <button
                                  key={pm.id}
                                  type="button"
                                  disabled={actionBusy === order.orderId || isActive}
                                  onClick={() =>
                                    void updateOrder(
                                      order.orderId,
                                      { paymentMethod: pm.id },
                                      `Payment type changed to ${pm.label} for ${order.orderId}.`,
                                    )
                                  }
                                  className={`press-feedback min-h-[36px] rounded-[var(--radius-sm)] border px-2.5 text-xs font-semibold ${
                                    isActive
                                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                      : "border-[var(--border-strong)] bg-[var(--bg-page)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  {pm.label}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {["awaiting_payment", "pending", "preparing"].includes(order.status) && (
                          <button
                            type="button"
                            disabled={actionBusy === order.orderId}
                            onClick={() => {
                              if (confirmCancelId === order.orderId) {
                                void updateOrder(
                                  order.orderId,
                                  { status: "cancelled" },
                                  `Order ${order.orderId} cancelled.`,
                                );
                              } else {
                                setConfirmCancelId(order.orderId);
                              }
                            }}
                            className="press-feedback min-h-[42px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--status-danger)]"
                          >
                            {confirmCancelId === order.orderId ? "Confirm Cancel" : "Cancel"}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            setBillCopied(false);
                            setBillOrder(order);
                          }}
                          className="press-feedback inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <Printer className="h-3.5 w-3.5" strokeWidth={1.75} />
                          <span>Bill</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </PanelErrorBoundary>
        </main>

        {/* Manual Verbal Order Modal (Modifier-Aware) */}
        {showManual && snapshot && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="manual-order-title"
          >
            <div className="animate-sheet max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                <h2 id="manual-order-title" className="font-display text-lg font-semibold">
                  Punch Verbal Order
                </h2>
                <button
                  type="button"
                  onClick={() => setShowManual(false)}
                  aria-label="Close manual order modal"
                  className="touch-target inline-flex items-center justify-center"
                >
                  <X className="h-5 w-5" strokeWidth={1.75} />
                </button>
              </div>

              <div className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                    Table / Room
                  </label>
                  <select
                    value={manualTableId}
                    onChange={(e) => setManualTableId(e.target.value)}
                    className="mt-1 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                  >
                    {snapshot.tables
                      .filter((t) => t.active)
                      .map((t) => (
                        <option key={t.tableId} value={t.tableId}>
                          {t.label} ({t.zone})
                        </option>
                      ))}
                  </select>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={manualGuest}
                    onChange={(e) => setManualGuest(e.target.value)}
                    placeholder="Guest name (optional)"
                    className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                  />
                  <input
                    type="text"
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Kitchen note (optional)"
                    className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                  />
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <select
                    aria-label="Filter verbal order dishes by category"
                    value={manualCategory}
                    onChange={(e) => setManualCategory(e.target.value)}
                    className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                  >
                    {manualCategories.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name === "All" ? `All Categories (${c.count})` : `${c.name} (${c.count})`}
                      </option>
                    ))}
                  </select>
                  <input
                    type="search"
                    value={manualSearch}
                    onChange={(e) => setManualSearch(e.target.value)}
                    placeholder="Search dishes..."
                    aria-label="Search verbal order dishes"
                    className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                  />
                </div>

                <div className="max-h-72 divide-y divide-[var(--border-subtle)] overflow-y-auto border-y border-[var(--border-subtle)]">
                  {filteredManualMenu.map((item) => {
                    const qty = manualCart[item.itemId] ?? 0;
                    const chosenIds = manualMods[item.itemId] ?? [];
                    return (
                      <div key={item.itemId} className="py-2.5 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-medium text-[var(--text-primary)]">{item.name}</div>
                            <div className="font-mono-tabular text-xs text-[var(--text-muted)]">
                              {snapshot.venue.currencySymbol}
                              {item.price}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => incrementManualDish(item, -1)}
                              className="h-9 w-9 rounded-[var(--radius-sm)] border border-[var(--border-strong)]"
                            >
                              -
                            </button>
                            <span className="font-mono-tabular w-5 text-center text-xs font-semibold">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => incrementManualDish(item, 1)}
                              className="h-9 w-9 rounded-[var(--radius-sm)] border border-[var(--border-strong)]"
                            >
                              +
                            </button>
                          </div>
                        </div>

                        {qty > 0 && item.modifiers.length > 0 && (
                          <div className="mt-2 space-y-1.5 ps-2">
                            {item.modifiers.map((grp, gIdx) => (
                              <div key={grp.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                                <span className="font-semibold text-[var(--text-muted)]">
                                  {grp.name}
                                  {grp.required ? "*" : ""}:
                                </span>
                                {grp.options.map((opt) => {
                                  const selected = chosenIds.includes(opt.id);
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => toggleManualMod(item, gIdx, opt.id)}
                                      className={`rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs ${
                                        selected
                                          ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                                          : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      {opt.label}
                                      {opt.delta > 0 ? ` (+${snapshot.venue.currencySymbol}${opt.delta})` : ""}
                                    </button>
                                  );
                                })}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {manualError && <p className="text-xs text-[var(--status-danger)]">{manualError}</p>}

                <button
                  type="button"
                  disabled={actionBusy === "manual"}
                  onClick={() => void submitManualOrder()}
                  className="press-feedback flex min-h-[48px] w-full items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)]"
                >
                  {actionBusy === "manual" ? "Sending..." : "Send Verbal Order to Kitchen"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Waiter UPI Payment QR Modal (Static & Dynamic QR) */}
        {qrOrder && snapshot && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="staff-upi-qr-title"
            onClick={() => setQrOrder(null)}
          >
            <div
              className="animate-sheet max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <h2 id="staff-upi-qr-title" className="font-display text-lg font-semibold">
                    Collect UPI · {qrOrder.orderId}
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    {qrOrder.tableLabel} · Amount due:{" "}
                    <span className="font-mono-tabular font-semibold text-[var(--text-primary)]">
                      {snapshot.venue.currencySymbol}
                      {qrOrder.total.toFixed(2)}
                    </span>
                    {qrOrder.paymentTxnId ? ` · Submitted Ref: ${qrOrder.paymentTxnId}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setQrOrder(null)}
                  aria-label="Close UPI QR modal"
                  className="touch-target inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)]"
                >
                  <X className="h-5 w-5" strokeWidth={1.75} />
                </button>
              </div>

              {staffUpiVpa && staffStaticQrUrl && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {(
                    [
                      { id: "both", label: "Show Both QRs" },
                      { id: "dynamic", label: "Dynamic QR (Exact ₹)" },
                      { id: "static", label: "Static Merchant QR" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setQrMode(m.id)}
                      className={`min-h-[36px] rounded-[var(--radius-sm)] border px-3 text-xs font-semibold ${
                        qrMode === m.id
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}

              <div
                className={`mt-4 grid gap-4 ${
                  qrMode === "both" && dynamicQrDataUrl && staffStaticQrUrl ? "sm:grid-cols-2" : ""
                }`}
              >
                {(qrMode === "both" || qrMode === "dynamic") && dynamicQrDataUrl && (
                  <div className="flex flex-col items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-page)] p-3 text-center">
                    <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
                      Dynamic QR ({snapshot.venue.currencySymbol}
                      {qrOrder.total.toFixed(2)} Pre-filled)
                    </span>
                    <Image
                      src={dynamicQrDataUrl}
                      alt={`Dynamic exact-amount UPI QR for ${qrOrder.orderId}`}
                      width={180}
                      height={180}
                      unoptimized
                      className="h-44 w-44 rounded-[var(--radius-sm)] bg-white p-1.5"
                    />
                    <span className="font-mono-tabular text-xs text-[var(--text-secondary)]">
                      {staffUpiVpa}
                    </span>
                  </div>
                )}

                {(qrMode === "both" || qrMode === "static") &&
                  staffStaticQrUrl &&
                  brokenStaticQrUrl !== staffStaticQrUrl && (
                    <div className="flex flex-col items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3 text-center">
                      <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                        Static Merchant QR
                      </span>
                      <Image
                        src={staffStaticQrUrl}
                        alt={`Static Merchant UPI QR for ${snapshot.venue.name}`}
                        width={180}
                        height={180}
                        unoptimized
                        onError={() => setBrokenStaticQrUrl(staffStaticQrUrl)}
                        className="h-44 w-44 rounded-[var(--radius-sm)] bg-white object-contain p-1.5"
                      />
                      <span className="text-xs text-[var(--text-muted)]">
                        Guest enters {snapshot.venue.currencySymbol}
                        {qrOrder.total.toFixed(2)} manually
                      </span>
                    </div>
                  )}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4">
                {staffUpiVpa && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(staffUpiVpa);
                      setQrCopied(true);
                      setTimeout(() => setQrCopied(false), 2000);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    {qrCopied ? (
                      <Check className="h-3.5 w-3.5 text-[var(--status-ready)]" strokeWidth={1.75} />
                    ) : (
                      <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                    )}
                    <span>{qrCopied ? "Copied VPA" : "Copy UPI ID"}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={actionBusy === qrOrder.orderId}
                  onClick={() => {
                    const id = qrOrder.orderId;
                    const patch =
                      qrOrder.status === "awaiting_payment"
                        ? { status: "pending" as const, paymentStatus: "paid" as const, paymentMethod: "upi" as const }
                        : { paymentStatus: "paid" as const, paymentMethod: "upi" as const };
                    void updateOrder(id, patch, `${id} verified & marked PAID via UPI.`).then((ok) => {
                      if (ok) setQrOrder(null);
                    });
                  }}
                  className="press-feedback ms-auto inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                >
                  <Smartphone className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Confirm UPI Received</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Mobile-Friendly Bill & Receipt Modal */}
        {billOrder && snapshot && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="staff-bill-title"
            onClick={() => setBillOrder(null)}
          >
            <div
              className="animate-sheet max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <h2 id="staff-bill-title" className="font-display text-lg font-semibold">
                    {snapshot.venue.name} · Guest Bill
                  </h2>
                  <p className="font-mono-tabular mt-0.5 text-xs text-[var(--text-muted)]">
                    {billOrder.orderId} · {billOrder.tableLabel}
                  </p>
                  {billOrder.customerName && (
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {billOrder.customerName}
                      {billOrder.customerPhone ? ` · ${billOrder.customerPhone}` : ""}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setBillOrder(null)}
                  aria-label="Close bill preview"
                  className="touch-target inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)]"
                >
                  <X className="h-5 w-5" strokeWidth={1.75} />
                </button>
              </div>

              <div className="mt-4 divide-y divide-[var(--border-subtle)] border-b border-[var(--border-subtle)] pb-3">
                {billOrder.items.map((l, i) => (
                  <div key={`${l.id}-${i}`} className="flex items-start justify-between gap-3 py-2 text-sm">
                    <div>
                      <span className="font-medium text-[var(--text-primary)]">
                        {l.qty}x {l.name}
                      </span>
                      {l.modifiers.length > 0 && (
                        <p className="text-xs text-[var(--text-muted)]">
                          {l.modifiers.map((m) => m.label).join(", ")}
                        </p>
                      )}
                    </div>
                    <span className="font-mono-tabular shrink-0 text-[var(--text-primary)]">
                      {snapshot.venue.currencySymbol}
                      {l.lineTotal.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="mt-3 space-y-1.5 text-sm">
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>Subtotal</span>
                  <span className="font-mono-tabular">
                    {snapshot.venue.currencySymbol}
                    {billOrder.subtotal.toFixed(2)}
                  </span>
                </div>
                {billOrder.discountAmount > 0 && (
                  <div className="flex justify-between text-[var(--status-ready)]">
                    <span>Discount ({billOrder.couponCode})</span>
                    <span className="font-mono-tabular">
                      -{snapshot.venue.currencySymbol}
                      {billOrder.discountAmount.toFixed(2)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>Tax & Charges</span>
                  <span className="font-mono-tabular">
                    {snapshot.venue.currencySymbol}
                    {(billOrder.tax + billOrder.serviceCharge).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[var(--border-subtle)] pt-2 text-base font-semibold text-[var(--text-primary)]">
                  <span>
                    Total ({billOrder.paymentStatus.toUpperCase()} ·{" "}
                    {billOrder.paymentMethod.replace("_", " ").toUpperCase()})
                  </span>
                  <span className="font-mono-tabular">
                    {snapshot.venue.currencySymbol}
                    {billOrder.total.toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const lines = [
                      `${snapshot.venue.name} - ${billOrder.tableLabel}`,
                      `Order: ${billOrder.orderId}`,
                      ...billOrder.items.map(
                        (l) => `${l.qty}x ${l.name} = ${snapshot.venue.currencySymbol}${l.lineTotal.toFixed(2)}`,
                      ),
                      `Total (${billOrder.paymentStatus.toUpperCase()} ${billOrder.paymentMethod.replace("_", " ").toUpperCase()}): ${snapshot.venue.currencySymbol}${billOrder.total.toFixed(2)}`,
                    ];
                    void navigator.clipboard?.writeText(lines.join("\n"));
                    setBillCopied(true);
                    setTimeout(() => setBillCopied(false), 2000);
                  }}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold text-[var(--text-primary)]"
                >
                  {billCopied ? (
                    <Check className="h-3.5 w-3.5 text-[var(--status-ready)]" strokeWidth={1.75} />
                  ) : (
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  <span>{billCopied ? "Copied" : "Copy Receipt"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPrintOrder(billOrder);
                    setTimeout(() => window.print(), 100);
                  }}
                  className="press-feedback inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-contrast)]"
                >
                  <Printer className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Print Bill</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Thermal Guest Bill Printable Section */}
      {printOrder && snapshot && (
        <div className="print-only thermal-ticket">
          <div style={{ fontWeight: 700, fontSize: "14px" }}>{snapshot.venue.name}</div>
          {snapshot.venue.gstNumber && <div>GSTIN: {snapshot.venue.gstNumber}</div>}
          <div>{printOrder.tableLabel}</div>
          <div>Order: {printOrder.orderId}</div>
          <div>Date: {printOrder.localDate}</div>
          <div className="thermal-divider" />
          {printOrder.items.map((l, i) => (
            <div key={i} style={{ marginBottom: "4px" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>
                  {l.qty}x {l.name}
                </span>
                <span>
                  {snapshot.venue.currencySymbol}
                  {l.lineTotal.toFixed(2)}
                </span>
              </div>
              {l.modifiers.length > 0 && (
                <div style={{ fontSize: "11px" }}>
                  + {l.modifiers.map((m) => m.label).join(", ")}
                </div>
              )}
            </div>
          ))}
          <div className="thermal-divider" />
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span>Subtotal</span>
            <span>
              {snapshot.venue.currencySymbol}
              {printOrder.subtotal.toFixed(2)}
            </span>
          </div>
          {printOrder.discountAmount > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Discount ({printOrder.couponCode})</span>
              <span>
                -{snapshot.venue.currencySymbol}
                {printOrder.discountAmount.toFixed(2)}
              </span>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span>Tax & Charges</span>
            <span>
              {snapshot.venue.currencySymbol}
              {(printOrder.tax + printOrder.serviceCharge).toFixed(2)}
            </span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, marginTop: "4px" }}>
            <span>TOTAL ({printOrder.paymentStatus.toUpperCase()})</span>
            <span>
              {snapshot.venue.currencySymbol}
              {printOrder.total.toFixed(2)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
