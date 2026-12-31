"use client";

import {
  Bell,
  ChevronRight,
  Clock,
  Minus,
  Plus,
  Receipt,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import type { CartEntry, SavedOrderRef } from "./types";

interface PosOrderTicketDockProps {
  tableLabel: string;
  zone: string;
  tableType: string;
  currencySymbol: string;
  isOpen: boolean;
  cart: CartEntry[];
  cartSubtotal: number;
  estCharges: number;
  estTotal: number;
  appliedDiscount: number;
  couponCode?: string;
  savedOrders: SavedOrderRef[];
  liveOrderStates: Record<string, { status: string; paymentStatus: string }>;
  onAdjustQty: (key: string, delta: number) => void;
  onClearCart: () => void;
  onOpenCheckout: () => void;
  onOpenWaiter: () => void;
  onOpenTracker: (orderId: string) => void;
}

/** Persistent right-hand POS Order Ticket dock shown on desktop viewports. */
export function PosOrderTicketDock({
  tableLabel,
  zone,
  tableType,
  currencySymbol,
  isOpen,
  cart,
  cartSubtotal,
  estCharges,
  estTotal,
  appliedDiscount,
  couponCode,
  savedOrders,
  liveOrderStates,
  onAdjustQty,
  onClearCart,
  onOpenCheckout,
  onOpenWaiter,
  onOpenTracker,
}: PosOrderTicketDockProps) {
  const itemCount = cart.reduce((sum, item) => sum + item.qty, 0);
  const fmt = (val: number) => val.toFixed(2).replace(/\.00$/, "");

  return (
    <aside
      aria-label="Live POS Order Ticket"
      className="hidden lg:sticky lg:top-[74px] lg:flex lg:max-h-[calc(100dvh-90px)] lg:flex-col lg:overflow-hidden lg:rounded-[var(--radius-md)] lg:border lg:border-[var(--border-subtle)] lg:bg-[var(--bg-surface)]/95 lg:backdrop-blur-md"
    >
      {/* Ticket Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
            <h2 className="font-display truncate text-base font-semibold text-[var(--text-primary)]">
              Order Ticket
            </h2>
          </div>
          <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
            {tableLabel} · {zone}
          </p>
        </div>

        {cart.length > 0 ? (
          <button
            type="button"
            onClick={onClearCart}
            aria-label="Clear ticket"
            className="press-feedback inline-flex min-h-[34px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--text-muted)] hover:border-[var(--status-danger)] hover:text-[var(--status-danger)]"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Clear</span>
          </button>
        ) : (
          <span className="font-mono-tabular rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-muted)]">
            0 items
          </span>
        )}
      </div>

      {/* Line Items Body */}
      <div className="min-h-[180px] flex-1 overflow-y-auto px-4 py-3">
        {cart.length === 0 ? (
          <div className="flex h-full min-h-[210px] flex-col items-center justify-center py-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--accent)]">
              <ShoppingBag className="h-5 w-5" strokeWidth={1.6} />
            </div>
            <p className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
              Ticket is empty
            </p>
            <p className="mt-1 max-w-[22ch] text-xs text-[var(--text-muted)]">
              Select a category and tap items to add them to this table ticket.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {cart.map((entry) => (
              <div
                key={entry.key}
                className="animate-fade-rise flex items-start justify-between gap-2.5 py-3 first:pt-1"
              >
                <div className="min-w-0 flex-1 text-start">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {entry.name}
                  </p>
                  {entry.modifierLabels.length > 0 && (
                    <p className="mt-0.5 line-clamp-1 text-xs text-[var(--text-muted)]">
                      {entry.modifierLabels.join(", ")}
                    </p>
                  )}
                  <p className="font-mono-tabular mt-1 text-xs font-medium text-[var(--text-secondary)]">
                    {currencySymbol}
                    {fmt(entry.unitPrice * entry.qty)}
                  </p>
                </div>

                <div className="inline-flex min-h-[34px] shrink-0 items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)]">
                  <button
                    type="button"
                    aria-label={`Remove ${entry.name}`}
                    onClick={() => onAdjustQty(entry.key, -1)}
                    className="inline-flex h-8 w-8 items-center justify-center text-[var(--text-primary)] hover:text-[var(--accent)]"
                  >
                    <Minus className="h-3 w-3" strokeWidth={2} />
                  </button>
                  <span className="font-mono-tabular min-w-[18px] text-center text-xs font-semibold">
                    {entry.qty}
                  </span>
                  <button
                    type="button"
                    aria-label={`Add one ${entry.name}`}
                    onClick={() => onAdjustQty(entry.key, 1)}
                    className="inline-flex h-8 w-8 items-center justify-center text-[var(--accent)]"
                  >
                    <Plus className="h-3 w-3" strokeWidth={2} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Summary & POS Actions */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-4">
        {cart.length > 0 && (
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between text-[var(--text-secondary)]">
              <span>Subtotal ({itemCount})</span>
              <span className="font-mono-tabular">
                {currencySymbol}
                {cartSubtotal.toFixed(2)}
              </span>
            </div>
            {appliedDiscount > 0 && (
              <div className="flex justify-between text-[var(--status-ready)]">
                <span>Promo {couponCode ? `(${couponCode})` : ""}</span>
                <span className="font-mono-tabular">
                  -{currencySymbol}
                  {appliedDiscount.toFixed(2)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-[var(--text-secondary)]">
              <span>Est. Tax & Charges</span>
              <span className="font-mono-tabular">
                {currencySymbol}
                {estCharges.toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between border-t border-[var(--border-subtle)] pt-2 text-sm font-semibold text-[var(--text-primary)]">
              <span>Estimated Total</span>
              <span className="font-mono-tabular">
                {currencySymbol}
                {estTotal.toFixed(2)}
              </span>
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={cart.length === 0 || !isOpen}
          onClick={onOpenCheckout}
          className="press-feedback flex min-h-[46px] w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-45"
        >
          <span>{cart.length === 0 ? "Add Items to Order" : "Checkout & Pay"}</span>
          <span className="inline-flex items-center gap-1 font-mono-tabular">
            {cart.length > 0 ? `${currencySymbol}${fmt(estTotal)}` : ""}
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </span>
        </button>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onOpenWaiter}
            className="press-feedback inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
          >
            <Bell className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
            <span>{tableType === "room" ? "Assistance" : "Call Waiter"}</span>
          </button>

          {savedOrders.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenTracker(savedOrders[0]!.orderId)}
              className="press-feedback inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
            >
              <Clock className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
              <span>
                Track ({savedOrders.length})
                {liveOrderStates[savedOrders[0]!.orderId]?.status === "ready" ? " · Ready" : ""}
              </span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
