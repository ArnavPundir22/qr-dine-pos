"use client";

import { AlertCircle, Bell, CheckCircle2, ChefHat, Clock, CreditCard, Loader2, RefreshCw, Star, Utensils, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderStatus } from "@/lib/domain/schemas";
import type { SavedOrderRef, TrackedOrderDetail } from "./types";

interface OrderTrackerModalProps {
  slug: string;
  currencySymbol: string;
  orders: SavedOrderRef[];
  initialOrderId?: string;
  notifPermission?: NotificationPermission | "unsupported";
  onEnablePhoneAlerts?: () => void;
  onOrderSnapshot?: (orderId: string, status: string, paymentStatus: string) => void;
  onDismissOrder?: (orderId: string) => void;
  onClose: () => void;
}

const STEPS: { id: OrderStatus; label: string; Icon: typeof Clock }[] = [
  { id: "pending", label: "Received", Icon: Clock },
  { id: "preparing", label: "Preparing", Icon: ChefHat },
  { id: "ready", label: "Ready", Icon: Utensils },
  { id: "served", label: "Served", Icon: CheckCircle2 },
];

export function OrderTrackerModal({
  slug,
  currencySymbol,
  orders,
  initialOrderId,
  notifPermission = "unsupported",
  onEnablePhoneAlerts,
  onOrderSnapshot,
  onDismissOrder,
  onClose,
}: OrderTrackerModalProps) {
  const [selectedId, setSelectedId] = useState(initialOrderId || orders[0]?.orderId || "");
  const [detail, setDetail] = useState<TrackedOrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Post-meal feedback state
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [fbPending, setFbPending] = useState(false);
  const [fbDone, setFbDone] = useState(false);
  const [fbError, setFbError] = useState("");

  const closeRef = useRef<HTMLButtonElement>(null);
  const activeRef = orders.find((o) => o.orderId === selectedId) ?? orders[0];

  const loadOrder = useCallback(async () => {
    if (!activeRef) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/r/${slug}/orders/${encodeURIComponent(activeRef.orderId)}?token=${encodeURIComponent(activeRef.trackerToken)}`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setError(body.error?.message || "Could not load order status.");
        return;
      }
      const nextDetail = (await res.json()) as TrackedOrderDetail;
      setDetail(nextDetail);
      onOrderSnapshot?.(nextDetail.orderId, nextDetail.status, nextDetail.paymentStatus);
    } catch {
      setError("Network error loading order status.");
    } finally {
      setLoading(false);
    }
  }, [activeRef, onOrderSnapshot, slug]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    setFbDone(false);
    setFbError("");
    setComment("");
    void loadOrder();
    if (!activeRef) return;

    const es = new EventSource(
      `/api/r/${slug}/orders/stream?orderId=${encodeURIComponent(activeRef.orderId)}&token=${encodeURIComponent(activeRef.trackerToken)}`,
    );
    const onUpdate = (e: MessageEvent) => {
      try {
        const patch = JSON.parse(e.data) as Partial<TrackedOrderDetail>;
        setDetail((prev) => {
          const next = prev ? { ...prev, ...patch } : prev;
          if (next) {
            onOrderSnapshot?.(next.orderId, next.status, next.paymentStatus);
          } else if (patch.orderId && patch.status && patch.paymentStatus) {
            onOrderSnapshot?.(patch.orderId, patch.status, patch.paymentStatus);
          }
          return next;
        });
      } catch {
        // Ignore malformed SSE payload
      }
    };
    es.addEventListener("order.updated", onUpdate);
    es.addEventListener("order.paid", onUpdate);
    es.onopen = () => {
      void loadOrder();
    };
    return () => es.close();
  }, [activeRef, loadOrder, onOrderSnapshot, slug]);

  async function submitFeedback() {
    if (!activeRef) return;
    setFbPending(true);
    setFbError("");
    try {
      const res = await fetch(`/api/r/${slug}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: activeRef.orderId,
          trackerToken: activeRef.trackerToken,
          rating,
          comment: comment.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setFbError(data.error?.message || "Could not submit feedback.");
        return;
      }
      setFbDone(true);
    } catch {
      setFbError("Network error submitting feedback.");
    } finally {
      setFbPending(false);
    }
  }

  const currentIdx = detail ? STEPS.findIndex((s) => s.id === detail.status) : -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tracker-dialog-title"
      onClick={onClose}
    >
      <div
        className="animate-sheet max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2
              id="tracker-dialog-title"
              className="font-display text-xl font-semibold text-[var(--text-primary)]"
            >
              Order Status
            </h2>
            {detail && (
              <p className="font-mono-tabular mt-0.5 text-xs text-[var(--text-muted)]">
                {detail.orderId} · {detail.tableLabel}
              </p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close order tracker"
            className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        {notifPermission === "default" && onEnablePhoneAlerts && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 py-2 text-xs">
            <span className="text-[var(--text-secondary)]">
              Get phone notifications when food is preparing or ready.
            </span>
            <button
              type="button"
              onClick={onEnablePhoneAlerts}
              className="press-feedback inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent)] px-2.5 text-xs font-semibold text-[var(--accent-contrast)]"
            >
              <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Enable Alerts</span>
            </button>
          </div>
        )}
        {notifPermission === "granted" && (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--status-ready)]">
            <Bell className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Live order alerts enabled on this device</span>
          </p>
        )}

        {orders.length > 1 && (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {orders.map((o) => (
              <button
                key={o.orderId}
                type="button"
                onClick={() => setSelectedId(o.orderId)}
                className={`font-mono-tabular min-h-[36px] shrink-0 rounded-[var(--radius-pill)] border px-3 text-xs font-medium ${
                  o.orderId === activeRef?.orderId
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                }`}
              >
                {o.orderId.slice(-9)}
              </button>
            ))}
          </div>
        )}

        {loading && !detail && (
          <div className="flex items-center gap-2 py-8 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
            <span>Loading order status...</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={loadOrder}
              className="inline-flex items-center gap-1 font-semibold underline"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              Retry
            </button>
          </div>
        )}

        {detail && (
          <div className="mt-4 space-y-5">
            {detail.status === "awaiting_payment" ? (
              <div className="flex items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--status-pending)] bg-[var(--status-pending-bg)] p-3 text-sm font-medium text-[var(--status-pending)]">
                <CreditCard className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span>
                  {detail.paymentMethod === "upi"
                    ? "Waiting for staff to verify UPI payment before sending to kitchen."
                    : "Waiting for online payment confirmation before sending to kitchen."}
                </span>
              </div>
            ) : detail.status === "cancelled" ? (
              <div className="flex items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-sm font-medium text-[var(--status-danger)]">
                <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                <span>This order was cancelled. Ask staff for details.</span>
              </div>
            ) : (
              <ol className="grid grid-cols-4 gap-2 border-b border-[var(--border-subtle)] pb-4">
                {STEPS.map((step, idx) => {
                  const reached = idx <= currentIdx;
                  const Icon = step.Icon;
                  return (
                    <li key={step.id} className="text-start">
                      <div
                        className={`flex items-center gap-1.5 text-xs font-semibold ${
                          reached ? "text-[var(--status-ready)]" : "text-[var(--text-muted)]"
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                        <span>{step.label}</span>
                      </div>
                      <div
                        className={`mt-1.5 h-1 rounded-full ${
                          reached ? "bg-[var(--status-ready)]" : "bg-[var(--border-subtle)]"
                        }`}
                      />
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="divide-y divide-[var(--border-subtle)] border-b border-[var(--border-subtle)] pb-3">
              {detail.items.map((line, i) => (
                <div key={`${line.id}-${i}`} className="flex items-start justify-between gap-3 py-2 text-sm">
                  <div>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {line.qty}x {line.name}
                    </span>
                    {line.modifiers.length > 0 && (
                      <p className="text-xs text-[var(--text-muted)]">
                        {line.modifiers.map((m) => m.label).join(", ")}
                      </p>
                    )}
                    {line.note && (
                      <p className="text-xs text-[var(--text-secondary)]">Note: {line.note}</p>
                    )}
                  </div>
                  <span className="font-mono-tabular shrink-0 text-[var(--text-primary)]">
                    {currencySymbol}
                    {line.lineTotal.toFixed(2)}
                  </span>
                </div>
              ))}
            </div>

            <div className="space-y-1 text-sm">
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>Subtotal</span>
                <span className="font-mono-tabular">
                  {currencySymbol}
                  {detail.subtotal.toFixed(2)}
                </span>
              </div>
              {detail.discountAmount > 0 && (
                <div className="flex justify-between text-[var(--status-ready)]">
                  <span>Discount ({detail.couponCode})</span>
                  <span className="font-mono-tabular">
                    -{currencySymbol}
                    {detail.discountAmount.toFixed(2)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[var(--text-secondary)]">
                <span>Taxes & Charges</span>
                <span className="font-mono-tabular">
                  {currencySymbol}
                  {(detail.tax + detail.serviceCharge).toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between border-t border-[var(--border-subtle)] pt-2 font-semibold text-[var(--text-primary)]">
                <span>
                  Total (
                  {detail.paymentStatus === "paid"
                    ? "Paid"
                    : detail.paymentMethod === "upi"
                      ? "UPI Submitted"
                      : "Pay Counter / Waiter"}
                  )
                </span>
                <span className="font-mono-tabular">
                  {currencySymbol}
                  {detail.total.toFixed(2)}
                </span>
              </div>
            </div>

            {(detail.status === "served" || detail.paymentStatus === "paid") && (
              <div className="border-t border-[var(--border-subtle)] pt-4">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Rate Your Experience
                </h3>
                {fbDone ? (
                  <p className="mt-2 flex items-center gap-2 text-xs font-medium text-[var(--status-ready)]">
                    <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} />
                    Thank you for sharing your feedback.
                  </p>
                ) : (
                  <div className="mt-2 space-y-3">
                    <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setRating(n)}
                          aria-label={`${n} star`}
                          className="touch-target inline-flex items-center justify-center rounded-[var(--radius-sm)]"
                        >
                          <Star
                            className={`h-6 w-6 ${
                              n <= rating
                                ? "fill-[var(--accent)] text-[var(--accent)]"
                                : "text-[var(--border-strong)]"
                            }`}
                            strokeWidth={1.75}
                          />
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      maxLength={300}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Optional comment about the food or service"
                      className="block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                    />
                    {fbError && <p className="text-xs text-[var(--status-danger)]">{fbError}</p>}
                    <button
                      type="button"
                      disabled={fbPending}
                      onClick={submitFeedback}
                      className="press-feedback inline-flex min-h-[44px] items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                    >
                      {fbPending ? "Submitting..." : "Submit Feedback"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {onDismissOrder && (detail.status === "served" || detail.status === "cancelled") && (
              <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => onDismissOrder(detail.orderId)}
                  className="text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] underline"
                >
                  Dismiss Completed Order
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
