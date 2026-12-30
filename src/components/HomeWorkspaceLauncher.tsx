"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export function HomeWorkspaceLauncher() {
  const router = useRouter();
  const [slug, setSlug] = useState("");
  const [surface, setSurface] = useState<"staff" | "kitchen" | "admin">("staff");

  function openConsole(e: FormEvent) {
    e.preventDefault();
    const clean = slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "");
    if (!clean) return;
    router.push(`/r/${clean}/${surface}`);
  }

  return (
    <form onSubmit={openConsole} className="mt-3 flex flex-wrap items-center gap-2">
      <input
        type="text"
        required
        value={slug}
        onChange={(e) => setSlug(e.target.value)}
        placeholder="Venue slug (cedar-hearth)"
        aria-label="Venue slug"
        className="font-mono-tabular min-h-[44px] min-w-[180px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
      />
      <select
        value={surface}
        onChange={(e) => setSurface(e.target.value as "staff" | "kitchen" | "admin")}
        aria-label="Select console"
        className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)]"
      >
        <option value="staff">Waiter Floor</option>
        <option value="kitchen">Kitchen Display</option>
        <option value="admin">Admin Studio</option>
      </select>
      <button
        type="submit"
        className="press-feedback inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-sm font-semibold text-[var(--text-primary)]"
      >
        <span>Open</span>
        <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
      </button>
    </form>
  );
}
