"use client";

import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DietBadge } from "@/components/DietBadge";
import type { BootstrapMenuItem } from "./types";

interface DishModifierModalProps {
  item: BootstrapMenuItem;
  currencySymbol: string;
  onClose: () => void;
  onConfirm: (selectedIds: string[], note: string) => void;
}

export function DishModifierModal({
  item,
  currencySymbol,
  onClose,
  onConfirm,
}: DishModifierModalProps) {
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const g of item.modifiers) {
      if (g.required && g.options[0]) {
        init[g.id] = [g.options[0].id];
      } else {
        init[g.id] = [];
      }
    }
    return init;
  });
  const [note, setNote] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function toggleOption(groupId: string, optionId: string, maxSelect: number) {
    setSelectedByGroup((prev) => {
      const current = prev[groupId] ?? [];
      if (maxSelect === 1) {
        return { ...prev, [groupId]: current[0] === optionId ? [] : [optionId] };
      }
      if (current.includes(optionId)) {
        return { ...prev, [groupId]: current.filter((id) => id !== optionId) };
      }
      if (current.length >= maxSelect) {
        return { ...prev, [groupId]: [...current.slice(1), optionId] };
      }
      return { ...prev, [groupId]: [...current, optionId] };
    });
  }

  let extraDelta = 0;
  const allSelectedIds: string[] = [];
  let missingRequired = false;

  for (const g of item.modifiers) {
    const chosen = selectedByGroup[g.id] ?? [];
    if (g.required && chosen.length === 0) missingRequired = true;
    for (const optId of chosen) {
      allSelectedIds.push(optId);
      const opt = g.options.find((o) => o.id === optId);
      if (opt) extraDelta += opt.delta;
    }
  }

  const finalPrice = item.price + extraDelta;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modifier-dialog-title"
      onClick={onClose}
    >
      <div
        className="animate-sheet max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <DietBadge type={item.dietType} />
            <h2
              id="modifier-dialog-title"
              className="font-display mt-1 text-xl font-semibold text-[var(--text-primary)]"
            >
              {item.name}
            </h2>
            {item.description && (
              <p className="mt-1 text-sm text-[var(--text-secondary)]">{item.description}</p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close dish options"
            className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        <div className="mt-4 space-y-5">
          {item.modifiers.map((group) => {
            const chosen = selectedByGroup[group.id] ?? [];
            return (
              <fieldset key={group.id} className="border-b border-[var(--border-subtle)] pb-4">
                <legend className="flex w-full items-baseline justify-between text-sm font-semibold text-[var(--text-primary)]">
                  <span>{group.name}</span>
                  <span className="text-xs font-medium text-[var(--text-muted)]">
                    {group.required ? "Required" : `Up to ${group.maxSelect}`}
                  </span>
                </legend>
                <div className="mt-2.5 divide-y divide-[var(--border-subtle)]">
                  {group.options.map((opt) => {
                    const checked = chosen.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 py-2"
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type={group.maxSelect === 1 ? "radio" : "checkbox"}
                            name={`mod-${group.id}`}
                            checked={checked}
                            onChange={() => toggleOption(group.id, opt.id, group.maxSelect)}
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                          <span className="text-sm text-[var(--text-primary)]">{opt.label}</span>
                        </div>
                        <span className="font-mono-tabular text-xs font-medium text-[var(--text-secondary)]">
                          {opt.delta > 0 ? `+${currencySymbol}${opt.delta}` : "Included"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}

          <div>
            <label
              htmlFor="dish-kitchen-note"
              className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              Preparation Note (Optional)
            </label>
            <input
              id="dish-kitchen-note"
              type="text"
              maxLength={100}
              enterKeyHint="done"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Less spicy, no garlic, extra ice"
              className="mt-1.5 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="mt-6 pt-2">
          <button
            type="button"
            disabled={missingRequired}
            onClick={() => onConfirm(allSelectedIds, note.trim())}
            className="press-feedback flex min-h-[48px] w-full items-center justify-between rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="h-4 w-4" strokeWidth={2} />
              Add Item
            </span>
            <span className="font-mono-tabular">
              {currencySymbol}
              {finalPrice.toFixed(2).replace(/\.00$/, "")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
