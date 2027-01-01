"use client";

import Image from "next/image";
import { Sparkles, Utensils } from "lucide-react";

interface PosLoadingStageProps {
  venueName: string;
  tableLabel: string;
  zone: string;
  logoUrl?: string;
  phase: "landing" | "skeleton";
  onSkip?: () => void;
}

/** Interactive QR-landing loading curtain + sliding skeleton shadow showcase. */
export function PosLoadingStage({
  venueName,
  tableLabel,
  zone,
  logoUrl,
  phase,
  onSkip,
}: PosLoadingStageProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      onClick={onSkip}
      className="bg-hospitality-dining min-h-dvh pb-16"
    >
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 lg:px-6">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <Image
                src={logoUrl}
                alt={venueName}
                width={40}
                height={40}
                unoptimized
                className="h-10 w-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]">
                <Utensils className="h-5 w-5" strokeWidth={1.75} />
              </div>
            )}
            <div>
              <p className="font-display text-base font-semibold text-[var(--text-primary)] sm:text-lg">
                {venueName}
              </p>
              <p className="text-xs font-medium text-[var(--text-secondary)]">
                {tableLabel} · {zone}
              </p>
            </div>
          </div>

          {onSkip && (
            <button
              type="button"
              onClick={onSkip}
              className="press-feedback inline-flex min-h-[36px] items-center rounded-[var(--radius-pill)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Skip intro
            </button>
          )}
        </div>
        <div className="pos-progress-bar relative h-0.5 w-full overflow-hidden bg-[var(--border-subtle)]" />
      </header>

      <div className="mx-auto max-w-[1440px] px-4 pt-6 lg:px-6">
        {/* Interactive Terminal Initialization Banner */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
          <div className="flex items-center gap-3.5">
            <div className="relative flex h-12 w-12 items-center justify-center rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles className="h-5 w-5 animate-pulse" strokeWidth={1.75} />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--accent)]">
                {phase === "landing" ? "Table Terminal Connected" : "Syncing Live Kitchen Menu"}
              </p>
              <h1 className="font-display mt-0.5 text-xl font-semibold text-[var(--text-primary)] sm:text-2xl">
                {phase === "landing"
                  ? `Welcome to ${venueName}`
                  : "Preparing Categories & Fresh Availability"}
              </h1>
            </div>
          </div>
          <span className="font-mono-tabular rounded-[var(--radius-pill)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]">
            {tableLabel}
          </span>
        </div>

        {/* Sliding Skeleton Cards With Deep Shadow & Specular Sweep */}
        <div className="lg:grid lg:grid-cols-[248px_minmax(0,1fr)_336px] lg:gap-5 xl:grid-cols-[268px_minmax(0,1fr)_368px]">
          <div className="hidden space-y-2.5 lg:block">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div
                key={idx}
                style={{ animationDelay: `${idx * 40}ms` }}
                className="pos-skeleton-card pos-skeleton-shimmer flex h-14 items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-strong)]/70 bg-[var(--bg-surface)] px-3"
              >
                <div className="h-10 w-10 shrink-0 rounded-[var(--radius-sm)] bg-[#322921]" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 w-24 rounded bg-[#322921]" />
                  <div className="h-2.5 w-14 rounded bg-[#28211A]" />
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                style={{ animationDelay: `${idx * 45}ms` }}
                className="pos-skeleton-card pos-skeleton-shimmer overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-strong)]/70 bg-[var(--bg-surface)]"
              >
                <div className="aspect-[16/10] w-full bg-[#2B241D]" />
                <div className="space-y-2.5 p-3.5 sm:p-4">
                  <div className="h-4 w-3/4 rounded bg-[#352C24]" />
                  <div className="h-3 w-1/2 rounded bg-[#2A221C]" />
                </div>
              </div>
            ))}
          </div>

          <div className="hidden rounded-[var(--radius-md)] border border-[var(--border-strong)]/70 bg-[var(--bg-surface)] p-4 lg:block">
            <div className="pos-skeleton-card pos-skeleton-shimmer h-6 w-32 rounded bg-[#322921]" />
            <div className="mt-4 space-y-3">
              <div className="pos-skeleton-card pos-skeleton-shimmer h-16 rounded-[var(--radius-sm)] bg-[#2A221C]" />
              <div className="pos-skeleton-card pos-skeleton-shimmer h-16 rounded-[var(--radius-sm)] bg-[#2A221C]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Inline sliding skeleton grid rendered during filter switches or menu reloads. */
export function MenuGridSkeletonShow({ count = 6 }: { count?: number }) {
  return (
    <div
      aria-label="Loading menu items"
      className="mt-5 grid grid-cols-2 gap-3.5 sm:grid-cols-2 xl:grid-cols-3"
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          style={{ animationDelay: `${idx * 50}ms` }}
          className="pos-skeleton-card pos-skeleton-shimmer overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
        >
          <div className="aspect-[16/10] w-full bg-[var(--bg-subtle)]" />
          <div className="space-y-2.5 p-3.5 sm:p-4">
            <div className="h-4 w-4/5 rounded bg-[var(--bg-subtle)]" />
            <div className="h-3 w-3/5 rounded bg-[var(--bg-elevated)]" />
            <div className="flex items-center justify-between pt-2">
              <div className="h-4 w-14 rounded bg-[var(--bg-subtle)]" />
              <div className="h-8 w-20 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)]" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
