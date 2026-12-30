"use client";

import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  ChefHat,
  Loader2,
  QrCode,
  ShieldCheck,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";

interface SetupWizardProps {
  firstRunAvailable: boolean;
  sheetsConfigured: boolean;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function SetupWizardApp({
  firstRunAvailable,
  sheetsConfigured,
}: SetupWizardProps) {
  const [restaurantName, setRestaurantName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState("");
  const [currencyCode, setCurrencyCode] = useState("INR");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [taxPercent, setTaxPercent] = useState("5");
  const [tableCount, setTableCount] = useState("8");
  const [roomCount, setRoomCount] = useState("0");
  const [storageMode, setStorageMode] = useState<"local" | "sheets">(
    sheetsConfigured ? "sheets" : "local",
  );
  const [sheetId, setSheetId] = useState("");
  const [adminPin, setAdminPin] = useState("");
  const [staffPin, setStaffPin] = useState("");
  const [kitchenPin, setKitchenPin] = useState("");
  const [includeSampleMenu, setIncludeSampleMenu] = useState(false);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{
    slug: string;
    restaurantName: string;
    sampleQrPath: string;
    adminPath: string;
    staffPath: string;
    kitchenPath: string;
  } | null>(null);

  if (!firstRunAvailable && !created) {
    return (
      <div className="bg-hospitality-lounge min-h-dvh">
      <main className="animate-enter mx-auto max-w-xl px-4 py-12 text-start">
        <div className="border-t-2 border-[var(--accent)] border-x border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-sm p-6 rounded-[var(--radius-md)]">
          <div className="flex items-center gap-2 text-[var(--accent)]">
            <ShieldCheck className="h-5 w-5" strokeWidth={1.75} />
            <span className="text-xs font-semibold uppercase tracking-wider">Setup Locked</span>
          </div>
          <h1 className="font-display mt-3 text-2xl font-semibold text-[var(--text-primary)]">
            Workspace Already Initialized
          </h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            Initial restaurant setup is locked once the first venue exists. Sign in to the Vendor
            Control Plane to onboard additional properties or manage Google Sheets sync.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href="/vendor"
              className="press-feedback inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)]"
            >
              <span>Open Vendor Console</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-4 text-sm font-semibold"
            >
              Back Home
            </Link>
          </div>
        </div>
      </main>
      </div>
    );
  }

  if (created) {
    return (
      <div className="bg-hospitality-lounge min-h-dvh">
      <main className="animate-enter mx-auto max-w-2xl px-4 py-10 text-start">
        <div className="border-b border-[var(--border-subtle)] pb-6">
          <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--status-ready)]">
            <CheckCircle2 className="h-5 w-5" strokeWidth={1.75} />
            <span>Venue Provisioned</span>
          </div>
          <h1 className="font-display mt-2 text-3xl font-semibold text-[var(--text-primary)]">
            {created.restaurantName} is Ready
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            You are signed into Admin Studio. Open any console below to finish adding your menu or
            printing QR tent cards.
          </p>
        </div>

        <div className="mt-6 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <Link
            href={created.adminPath}
            className="flex min-h-[64px] items-center justify-between px-4 py-3 hover:bg-[var(--bg-subtle)]"
          >
            <div className="flex items-center gap-3">
              <ShieldCheck className="h-5 w-5 text-[var(--accent)]" strokeWidth={1.75} />
              <div>
                <div className="text-sm font-semibold">Open Owner Admin Studio</div>
                <div className="text-xs text-[var(--text-muted)]">
                  Add dishes, modifiers, payments, and print QR tent cards
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
          </Link>

          <Link
            href={created.staffPath}
            className="flex min-h-[64px] items-center justify-between px-4 py-3 hover:bg-[var(--bg-subtle)]"
          >
            <div className="flex items-center gap-3">
              <Users className="h-5 w-5 text-[var(--accent)]" strokeWidth={1.75} />
              <div>
                <div className="text-sm font-semibold">Open Waiter Floor Dashboard</div>
                <div className="text-xs text-[var(--text-muted)]">
                  Receive live waiter calls, take verbal orders, print bills
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
          </Link>

          <Link
            href={created.kitchenPath}
            className="flex min-h-[64px] items-center justify-between px-4 py-3 hover:bg-[var(--bg-subtle)]"
          >
            <div className="flex items-center gap-3">
              <ChefHat className="h-5 w-5 text-[var(--accent)]" strokeWidth={1.75} />
              <div>
                <div className="text-sm font-semibold">Open Kitchen Display (KDS)</div>
                <div className="text-xs text-[var(--text-muted)]">
                  Prepare live tickets and print kitchen order slips
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
          </Link>

          {created.sampleQrPath && (
            <Link
              href={created.sampleQrPath}
              className="flex min-h-[64px] items-center justify-between px-4 py-3 hover:bg-[var(--bg-subtle)]"
            >
              <div className="flex items-center gap-3">
                <QrCode className="h-5 w-5 text-[var(--accent)]" strokeWidth={1.75} />
                <div>
                  <div className="text-sm font-semibold">Preview Table 1 Guest QR Menu</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    Live signed customer menu experience
                  </div>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.75} />
            </Link>
          )}
        </div>
      </main>
      </div>
    );
  }

  async function submitSetup(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError("");

    try {
      const targetSheet = storageMode === "sheets" ? sheetId.trim() : "local";
      const res = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          restaurantName: restaurantName.trim(),
          slug: slug.trim(),
          ownerEmail: ownerEmail.trim(),
          sheetId: targetSheet,
          currencyCode,
          timezone,
          taxPercent: Number(taxPercent) || 0,
          tableCount: Number(tableCount) || 6,
          roomCount: Number(roomCount) || 0,
          adminPin: adminPin.trim(),
          staffPin: staffPin.trim(),
          kitchenPin: kitchenPin.trim(),
          includeSampleMenu,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        sampleQrPath?: string;
        adminPath?: string;
        staffPath?: string;
        kitchenPath?: string;
      };
      if (!res.ok) {
        setError(body.error?.message || "Setup failed. Check your fields and try again.");
        return;
      }
      setCreated({
        slug: slug.trim(),
        restaurantName: restaurantName.trim(),
        sampleQrPath: body.sampleQrPath || "",
        adminPath: body.adminPath || `/r/${slug.trim()}/admin`,
        staffPath: body.staffPath || `/r/${slug.trim()}/staff`,
        kitchenPath: body.kitchenPath || `/r/${slug.trim()}/kitchen`,
      });
    } catch {
      setError("Network error while creating workspace.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
    <main className="animate-enter mx-auto max-w-2xl px-4 py-8 sm:py-12 text-start">
      <header className="border-b border-[var(--border-subtle)] pb-6">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
          <Building2 className="h-4 w-4" strokeWidth={1.75} />
          <span>First-Run Setup</span>
        </div>
        <h1 className="font-display mt-2 text-3xl font-semibold text-[var(--text-primary)]">
          Set Up Your Restaurant or Hotel
        </h1>
        <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
          Configure your venue identity, tables, security PINs, and data store.{" "}
          {sheetsConfigured
            ? "Google Sheets API credentials detected — connect a Sheet ID or start locally."
            : "Durable local storage is ready now; you can connect a Google Sheet anytime from Vendor Console."}
        </p>
      </header>

      <form onSubmit={submitSetup} className="mt-6 space-y-6">
        <section className="space-y-4 border-b border-[var(--border-subtle)] pb-6">
          <h2 className="font-display text-lg font-semibold">1. Venue Details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Restaurant / Hotel Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={restaurantName}
                onChange={(e) => {
                  const v = e.target.value;
                  setRestaurantName(v);
                  if (!slugTouched) setSlug(slugify(v));
                }}
                placeholder="Cedar & Hearth Bistro"
                className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                URL Slug
              </label>
              <input
                type="text"
                required
                pattern="[a-z0-9-]{2,32}"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(slugify(e.target.value));
                }}
                placeholder="cedar-hearth"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Owner Contact Email
              </label>
              <input
                type="email"
                required
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="owner@venue.com"
                className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Currency
              </label>
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="AED">AED</option>
                <option value="SGD">SGD (S$)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Timezone
              </label>
              <input
                type="text"
                required
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Asia/Kolkata"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Tax %
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="40"
                value={taxPercent}
                onChange={(e) => setTaxPercent(e.target.value)}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>
          </div>
        </section>

        <section className="space-y-4 border-b border-[var(--border-subtle)] pb-6">
          <h2 className="font-display text-lg font-semibold">2. Tables, Rooms & Storage</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Initial Dining Tables
              </label>
              <input
                type="number"
                min="1"
                max="100"
                value={tableCount}
                onChange={(e) => setTableCount(e.target.value)}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Hotel Guest Rooms (Optional)
              </label>
              <input
                type="number"
                min="0"
                max="200"
                value={roomCount}
                onChange={(e) => setRoomCount(e.target.value)}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
              Database Backend
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setStorageMode("local")}
                className={`min-h-[48px] rounded-[var(--radius-sm)] border px-3 text-start text-sm ${
                  storageMode === "local"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                }`}
              >
                <div>Local Server Storage</div>
                <div className="text-xs font-normal text-[var(--text-muted)]">
                  Instant JSON storage on disk; attach Sheets later
                </div>
              </button>

              <button
                type="button"
                disabled={!sheetsConfigured}
                onClick={() => setStorageMode("sheets")}
                className={`min-h-[48px] rounded-[var(--radius-sm)] border px-3 text-start text-sm disabled:opacity-45 ${
                  storageMode === "sheets"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                }`}
              >
                <div>Google Sheets Database</div>
                <div className="text-xs font-normal text-[var(--text-muted)]">
                  {sheetsConfigured
                    ? "Sync tabs directly with a shared Google Sheet"
                    : "Configure GOOGLE_SA_POOL_JSON in .env to enable"}
                </div>
              </button>
            </div>

            {storageMode === "sheets" && (
              <input
                type="text"
                required
                minLength={10}
                value={sheetId}
                onChange={(e) => setSheetId(e.target.value)}
                placeholder="Paste Google Sheet ID (shared with Service Account)"
                className="font-mono-tabular mt-2 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            )}
          </div>

          <label className="flex items-center gap-2.5 text-sm text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={includeSampleMenu}
              onChange={(e) => setIncludeSampleMenu(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span>Seed 3 editable starter menu categories/items (you can edit or remove anytime)</span>
          </label>
        </section>

        <section className="space-y-4">
          <h2 className="font-display text-lg font-semibold">3. Console Security PINs (4–8 digits)</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Admin PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                required
                value={adminPin}
                onChange={(e) => setAdminPin(e.target.value)}
                placeholder="e.g. 4829"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Waiter PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                required
                value={staffPin}
                onChange={(e) => setStaffPin(e.target.value)}
                placeholder="e.g. 2468"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Kitchen PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                required
                value={kitchenPin}
                onChange={(e) => setKitchenPin(e.target.value)}
                placeholder="e.g. 1357"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
              />
            </div>
          </div>
        </section>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs font-medium text-[var(--status-danger)]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="submit"
            disabled={pending}
            className="press-feedback inline-flex min-h-[48px] items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-6 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
          >
            {pending && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />}
            <span>{pending ? "Creating Workspace..." : "Create Venue & Open Studio"}</span>
          </button>

          <Link
            href="/"
            className="inline-flex min-h-[48px] items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-4 text-sm font-semibold"
          >
            Cancel
          </Link>
        </div>
      </form>
    </main>
    </div>
  );
}
