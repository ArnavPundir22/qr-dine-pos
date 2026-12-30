"use client";

import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PanelErrorBoundary } from "@/components/ErrorBoundary";
import { vendorFetch } from "@/lib/client/api";
import type { TenantRecord } from "@/lib/domain/schemas";

interface EnrichedTenant extends TenantRecord {
  dlqCount: number;
  sampleQrUrl: string;
}

interface SetupStatus {
  sheetsConfigured: boolean;
  masterSheetId: string;
  serviceAccounts: { poolKey: string; email: string }[];
  storeMode: "memory" | "redis";
  s3Configured: boolean;
  telegramConfigured: boolean;
}

export function VendorConsoleApp({
  initiallyAuthenticated,
}: {
  initiallyAuthenticated: boolean;
}) {
  const [authed, setAuthed] = useState(initiallyAuthenticated);
  const [secret, setSecret] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState("");

  const [tenants, setTenants] = useState<EnrichedTenant[]>([]);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [resetUrl, setResetUrl] = useState("");

  // Onboard form
  const [slug, setSlug] = useState("");
  const [restaurantName, setRestaurantName] = useState("");
  const [sheetId, setSheetId] = useState("local");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [saPoolKey, setSaPoolKey] = useState("sa_01");
  const [currencyCode, setCurrencyCode] = useState("INR");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [taxPercent, setTaxPercent] = useState("5");
  const [tableCount, setTableCount] = useState("6");
  const [roomCount, setRoomCount] = useState("0");
  const [adminPin, setAdminPin] = useState("");
  const [staffPin, setStaffPin] = useState("");
  const [kitchenPin, setKitchenPin] = useState("");
  const [includeSampleMenu, setIncludeSampleMenu] = useState(false);

  // Per-tenant sheet linking & auto-create state
  const [editingSheetSlug, setEditingSheetSlug] = useState<string | null>(null);
  const [editingSheetId, setEditingSheetId] = useState("");
  const [createdSheetUrl, setCreatedSheetUrl] = useState("");
  const [showAppsScriptHelp, setShowAppsScriptHelp] = useState(false);
  const [sheetKit, setSheetKit] = useState<{
    appsScript: string;
    templates: { name: string; content: string }[];
  } | null>(null);
  const [loadingKit, setLoadingKit] = useState(false);

  const loadTenants = useCallback(async () => {
    setBusy("load");
    const [res, statusRes] = await Promise.all([
      vendorFetch("/api/vendor/tenants"),
      vendorFetch("/api/vendor/setup-status"),
    ]);
    if (res.status === 401 || statusRes.status === 401) {
      setAuthed(false);
      setBusy("");
      return;
    }
    if (res.ok) {
      const body = (await res.json()) as { tenants: EnrichedTenant[] };
      setTenants(body.tenants);
    }
    if (statusRes.ok) {
      setSetupStatus((await statusRes.json()) as SetupStatus);
    }
    setBusy("");
  }, []);

  useEffect(() => {
    if (authed) void loadTenants();
  }, [authed, loadTenants]);

  async function login(e: FormEvent) {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr("");
    try {
      const res = await fetch("/api/vendor/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ secret }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setLoginErr(body.error?.message || "Invalid vendor secret.");
        return;
      }
      setSecret("");
      setAuthed(true);
    } finally {
      setLoginBusy(false);
    }
  }

  async function initMasterDirectory() {
    setBusy("init-master");
    setMsg("");
    setErr("");
    const res = await vendorFetch("/api/vendor/init-master", { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as {
      spreadsheetTitle?: string;
      tabsCreated?: string[];
      error?: { message?: string };
    };
    if (!res.ok) {
      setErr(body.error?.message || "Failed to initialize Master Directory Sheet.");
    } else {
      setMsg(
        `Master Sheet "${body.spreadsheetTitle}" verified. Tabs created: ${
          body.tabsCreated && body.tabsCreated.length > 0 ? body.tabsCreated.join(", ") : "already present"
        }.`,
      );
    }
    setBusy("");
  }

  async function verifySheet() {
    if (!sheetId.trim() || sheetId.trim() === "local") return;
    setBusy("test-sheet");
    setMsg("");
    setErr("");
    const res = await vendorFetch("/api/vendor/test-sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sheetId: sheetId.trim(), saPoolKey }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      title?: string;
      tabs?: string[];
      error?: { message?: string };
    };
    if (!res.ok) {
      setErr(body.error?.message || "Sheet verification failed.");
    } else {
      setMsg(`Connected to Google Sheet "${body.title}" (${body.tabs?.length ?? 0} tabs found).`);
    }
    setBusy("");
  }

  async function toggleSheetKit() {
    const next = !showAppsScriptHelp;
    setShowAppsScriptHelp(next);
    if (next && !sheetKit && !loadingKit) {
      setLoadingKit(true);
      try {
        const res = await vendorFetch("/api/vendor/sheet-kit");
        if (res.ok) {
          setSheetKit(
            (await res.json()) as {
              appsScript: string;
              templates: { name: string; content: string }[];
            },
          );
        }
      } finally {
        setLoadingKit(false);
      }
    }
  }

  function downloadCsvTemplate(name: string, content: string) {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function autoCreateSheet() {
    setBusy("create-sheet");
    setMsg("");
    setErr("");
    setCreatedSheetUrl("");
    try {
      const res = await vendorFetch("/api/vendor/create-sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "venue",
          title: restaurantName.trim() || `${slug.trim() || "Venue"} — TablePulse POS`,
          slug: slug.trim() || undefined,
          saPoolKey,
          timezone,
          currencyCode,
          taxPercent: Number(taxPercent) || 5,
          tableCount: Number(tableCount) || 6,
          roomCount: Number(roomCount) || 0,
          adminPin: adminPin.trim() || undefined,
          staffPin: staffPin.trim() || undefined,
          kitchenPin: kitchenPin.trim() || undefined,
          includeSampleMenu,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        spreadsheetId?: string;
        spreadsheetUrl?: string;
        sheetId?: string;
        sheetUrl?: string;
        error?: { message?: string };
      };
      const newSheetId = body.spreadsheetId || body.sheetId;
      const newSheetUrl = body.spreadsheetUrl || body.sheetUrl || "";
      if (!res.ok || !newSheetId) {
        setErr(body.error?.message || "Failed to auto-create Google Sheet.");
      } else {
        setSheetId(newSheetId);
        setCreatedSheetUrl(newSheetUrl);
        setMsg(
          `Created formatted Google Sheet (${newSheetId}) with all 8 tabs, Daily_Summary formulas, PINs, and qr_secret.`,
        );
      }
    } finally {
      setBusy("");
    }
  }

  async function onboardTenant(e: FormEvent) {
    e.preventDefault();
    setBusy("create");
    setMsg("");
    setErr("");
    const res = await vendorFetch("/api/vendor/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        restaurantName,
        sheetId: sheetId.trim() || "local",
        ownerEmail,
        saPoolKey,
        currencyCode,
        timezone,
        taxPercent: Number(taxPercent) || 0,
        tableCount: Number(tableCount) || 6,
        roomCount: Number(roomCount) || 0,
        adminPin: adminPin.trim() || undefined,
        staffPin: staffPin.trim() || undefined,
        kitchenPin: kitchenPin.trim() || undefined,
        includeSampleMenu,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!res.ok) {
      setErr(body.error?.message || "Onboarding failed.");
    } else {
      setMsg(`Onboarded "${slug}" and initialized configuration.`);
      setSlug("");
      setRestaurantName("");
      setSheetId("local");
      setOwnerEmail("");
      setAdminPin("");
      setStaffPin("");
      setKitchenPin("");
      await loadTenants();
    }
    setBusy("");
  }

  async function saveTenantSheetLink(targetSlug: string) {
    if (!editingSheetId.trim()) return;
    setBusy(`sheet-${targetSlug}`);
    setMsg("");
    setErr("");
    const res = await vendorFetch("/api/vendor/tenants", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: targetSlug, sheetId: editingSheetId.trim() }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!res.ok) {
      setErr(body.error?.message || "Failed to update tenant spreadsheet.");
    } else {
      setMsg(`Linked spreadsheet "${editingSheetId.trim()}" to ${targetSlug} and synced schema.`);
      setEditingSheetSlug(null);
      setEditingSheetId("");
      await loadTenants();
    }
    setBusy("");
  }

  async function toggleStatus(t: EnrichedTenant) {
    const nextStatus = t.status === "active" ? "suspended" : "active";
    setBusy(`st-${t.slug}`);
    const res = await vendorFetch("/api/vendor/tenants", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: t.slug, status: nextStatus }),
    });
    if (res.ok) {
      setMsg(`Updated ${t.slug} status to ${nextStatus}.`);
      await loadTenants();
    }
    setBusy("");
  }

  async function runAllMigrations() {
    setBusy("migrate");
    const res = await vendorFetch("/api/vendor/migrate", { method: "POST" });
    if (res.ok) {
      setMsg("Schema migrations checked & applied across all active tenants.");
    }
    setBusy("");
  }

  async function issueResetLink(targetSlug: string) {
    setBusy(`rst-${targetSlug}`);
    const res = await vendorFetch("/api/vendor/reset-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: targetSlug, role: "admin" }),
    });
    if (res.ok) {
      const body = (await res.json()) as { resetUrl: string };
      setResetUrl(body.resetUrl);
      setMsg(`Generated 15-minute one-time admin PIN reset link for ${targetSlug}.`);
    }
    setBusy("");
  }

  async function logout() {
    await vendorFetch("/api/vendor/auth/logout", { method: "POST" });
    setAuthed(false);
    setTenants([]);
  }

  if (!authed) {
    return (
      <div className="bg-hospitality-lounge min-h-dvh">
      <main className="animate-enter mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8 text-start">
        <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] border-t-2 border-t-[var(--accent)] bg-[var(--bg-surface)]/95 backdrop-blur-sm p-6">
          <div className="flex items-center gap-2 text-[var(--accent)]">
            <Building2 className="h-5 w-5" strokeWidth={1.75} />
            <span className="text-xs font-semibold uppercase tracking-wider">Vendor Control Plane</span>
          </div>
          <h1 className="font-display mt-3 text-2xl font-semibold">Platform Vendor Login</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Verify server-side vendor secret (<code className="font-mono-tabular">VENDOR_ADMIN_SECRET</code>)
            to manage venues, Google Sheets provisioning, and PIN resets.
          </p>
          <form onSubmit={login} className="mt-5 space-y-4">
            <input
              type="password"
              required
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Vendor admin secret"
              className="min-h-[48px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
            />
            {loginErr && <p className="text-xs text-[var(--status-danger)]">{loginErr}</p>}
            <button
              type="submit"
              disabled={loginBusy}
              className="press-feedback flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)]"
            >
              {loginBusy && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />}
              <span>Sign In</span>
            </button>
          </form>
        </div>
      </main>
      </div>
    );
  }

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/88 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="text-start">
            <h1 className="font-display text-2xl font-semibold">Vendor SaaS Control Plane</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Onboard restaurants & hotels, configure Google Sheets sharding, and manage PIN resets.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {setupStatus?.sheetsConfigured && (
              <button
                type="button"
                disabled={busy === "init-master"}
                onClick={() => void initMasterDirectory()}
                className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold"
              >
                <Database className="h-4 w-4" strokeWidth={1.75} />
                Initialize Master Sheet
              </button>
            )}
            <button
              type="button"
              disabled={busy === "migrate"}
              onClick={() => void runAllMigrations()}
              className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold"
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
              Sync All Schemas
            </button>
            <button
              type="button"
              onClick={() => void loadTenants()}
              aria-label="Refresh tenants"
              className="touch-target inline-flex items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5"
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              aria-label="Sign out"
              className="touch-target inline-flex items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 py-6 text-start">
        {msg && (
          <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-xs font-medium text-[var(--status-ready)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>{msg}</span>
          </div>
        )}
        {err && (
          <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs font-medium text-[var(--status-danger)]">
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>{err}</span>
          </div>
        )}
        {resetUrl && (
          <div className="rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-surface)] p-3 font-mono-tabular text-xs break-all">
            One-time reset URL (15m): {resetUrl}
          </div>
        )}

        {/* Environment Readiness Strip */}
        {setupStatus && (
          <section className="border-b border-[var(--border-subtle)] pb-5">
            <div className="grid gap-3 text-xs sm:grid-cols-4">
              <div>
                <p className="uppercase text-[var(--text-muted)]">Database Mode</p>
                <p className="mt-1 font-semibold">
                  {setupStatus.sheetsConfigured
                    ? "Google Sheets API Connected"
                    : "Durable Local Disk JSON (data/local)"}
                </p>
              </div>
              <div>
                <p className="uppercase text-[var(--text-muted)]">Runtime Cache / Bus</p>
                <p className="mt-1 font-semibold uppercase">{setupStatus.storeMode}</p>
              </div>
              <div>
                <p className="uppercase text-[var(--text-muted)]">Image Uploads</p>
                <p className="mt-1 font-semibold">
                  {setupStatus.s3Configured ? "S3 / R2 CDN" : "Local Validated Storage"}
                </p>
              </div>
              <div>
                <p className="uppercase text-[var(--text-muted)]">Messaging</p>
                <p className="mt-1 font-semibold">
                  {setupStatus.telegramConfigured
                    ? "Telegram Bot Connected"
                    : "Telegram optional (set TELEGRAM_BOT_TOKEN)"}
                </p>
              </div>
            </div>

            {setupStatus.serviceAccounts.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>Share spreadsheets (Editor) with:</span>
                {setupStatus.serviceAccounts.map((sa) => (
                  <button
                    key={sa.poolKey}
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(sa.email);
                      setMsg(`Copied ${sa.email}`);
                    }}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono-tabular text-xs"
                  >
                    <span>
                      {sa.poolKey}: {sa.email}
                    </span>
                    <Copy className="h-3 w-3" strokeWidth={1.75} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        <PanelErrorBoundary panelName="Onboard Tenant">
          <section className="border-b border-[var(--border-subtle)] pb-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">Onboard New Venue</h2>
              <button
                type="button"
                onClick={() => void toggleSheetKit()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                <span>{showAppsScriptHelp ? "Hide Sheet Templates" : "Google Sheets Templates & 1-Click Script"}</span>
              </button>
            </div>

            {showAppsScriptHelp && (
              <div className="animate-enter mt-3 space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--text-secondary)]">
                <p className="font-semibold text-[var(--text-primary)]">
                  Google Sheets Provisioning Options
                </p>
                <p>
                  Live Google Sheets creation in your Drive requires Google Cloud Service Account credentials (
                  <code className="font-mono-tabular">GOOGLE_SA_POOL_JSON</code>) or running the 1-Click Apps Script inside your Google account—spreadsheets cannot be created inside Google Drive from a terminal without credentials.
                </p>
                <ul className="list-disc space-y-1 ps-5">
                  <li>
                    <strong>1-Click Apps Script:</strong> Open{" "}
                    <a
                      href="https://script.google.com"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--accent)] underline"
                    >
                      script.google.com
                    </a>
                    , paste <code className="font-mono-tabular">scripts/google-apps-script-setup.gs</code>, and run{" "}
                    <code className="font-mono-tabular">setupQrDineSheets()</code> to create formatted{" "}
                    <code className="font-mono-tabular">Master_Directory</code> + Venue sheets with{" "}
                    <code className="font-mono-tabular">Daily_Summary</code> formulas.
                  </li>
                  <li>
                    <strong>Ready-to-Import CSV Templates:</strong> Import the 10 tab CSVs in{" "}
                    <code className="font-mono-tabular">docs/sheet-templates/*.csv</code> (
                    <code className="font-mono-tabular">
                      Tenants, Platform_Audit, Config, Tables, Menu, Coupons, Orders, Waiter_Calls, Feedback, Daily_Summary
                    </code>
                    ).
                  </li>
                  <li>
                    <strong>API Auto-Create:</strong> When <code className="font-mono-tabular">GOOGLE_SA_POOL_JSON</code> is set, use the{" "}
                    <strong>Auto-Create</strong> button below.
                  </li>
                </ul>

                {loadingKit && (
                  <p className="text-[var(--text-muted)]">Loading Apps Script & CSV templates...</p>
                )}

                {sheetKit && (
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">
                        scripts/google-apps-script-setup.gs
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(sheetKit.appsScript);
                          setMsg("Copied 1-Click Google Apps Script to clipboard.");
                        }}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-2.5 text-xs font-semibold text-[var(--text-primary)]"
                      >
                        <Copy className="h-3 w-3" strokeWidth={1.75} />
                        Copy Apps Script
                      </button>
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                      {sheetKit.appsScript}
                    </pre>

                    {sheetKit.templates.length > 0 && (
                      <div>
                        <p className="mb-2 font-semibold text-[var(--text-primary)]">
                          Ready-to-Import CSV Templates ({sheetKit.templates.length})
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {sheetKit.templates.map((tpl) => (
                            <button
                              key={tpl.name}
                              type="button"
                              onClick={() => downloadCsvTemplate(tpl.name, tpl.content)}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-2.5 font-mono-tabular text-[11px] text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                              <Download className="h-3 w-3 text-[var(--accent)]" strokeWidth={1.75} />
                              {tpl.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <form onSubmit={onboardTenant} className="mt-3 space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  placeholder="slug (e.g. cedar-hearth)"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="text"
                  required
                  value={restaurantName}
                  onChange={(e) => setRestaurantName(e.target.value)}
                  placeholder="Venue Name"
                  className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="email"
                  required
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="Owner Email"
                  className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-6">
                <div className="sm:col-span-2 flex gap-2">
                  <input
                    type="text"
                    required
                    value={sheetId}
                    onChange={(e) => setSheetId(e.target.value)}
                    placeholder="Google Sheet ID or 'local'"
                    className="font-mono-tabular min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                  />
                  {(setupStatus?.sheetsConfigured || (setupStatus?.serviceAccounts.length ?? 0) > 0) && (
                    <button
                      type="button"
                      disabled={busy === "create-sheet"}
                      onClick={() => void autoCreateSheet()}
                      title="Auto-create a new formatted Google Sheet via Service Account"
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--accent)] px-2.5 text-xs font-semibold text-[var(--accent)]"
                    >
                      <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Auto-Create</span>
                    </button>
                  )}
                  {setupStatus?.sheetsConfigured && sheetId !== "local" && (
                    <button
                      type="button"
                      disabled={busy === "test-sheet"}
                      onClick={() => void verifySheet()}
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
                    >
                      Verify
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={currencyCode}
                  onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())}
                  placeholder="INR"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="Asia/Kolkata"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="number"
                  value={taxPercent}
                  onChange={(e) => setTaxPercent(e.target.value)}
                  placeholder="Tax %"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="text"
                  value={saPoolKey}
                  onChange={(e) => setSaPoolKey(e.target.value)}
                  placeholder="sa_01"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-6">
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,8}"
                  value={adminPin}
                  onChange={(e) => setAdminPin(e.target.value)}
                  placeholder="Admin PIN (4-8 digits)"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,8}"
                  value={staffPin}
                  onChange={(e) => setStaffPin(e.target.value)}
                  placeholder="Waiter PIN"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]{4,8}"
                  value={kitchenPin}
                  onChange={(e) => setKitchenPin(e.target.value)}
                  placeholder="Kitchen PIN"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="number"
                  min="1"
                  value={tableCount}
                  onChange={(e) => setTableCount(e.target.value)}
                  placeholder="Tables"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <input
                  type="number"
                  min="0"
                  value={roomCount}
                  onChange={(e) => setRoomCount(e.target.value)}
                  placeholder="Rooms"
                  className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                />
                <button
                  type="submit"
                  disabled={busy === "create"}
                  className="press-feedback inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                >
                  <Plus className="h-4 w-4" strokeWidth={1.75} />
                  Onboard Venue
                </button>
              </div>

              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={includeSampleMenu}
                  onChange={(e) => setIncludeSampleMenu(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>Include 3 starter dishes when initializing</span>
              </label>

              {createdSheetUrl && (
                <div className="rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-xs text-[var(--status-ready)]">
                  Auto-created spreadsheet:{" "}
                  <a
                    href={createdSheetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono-tabular underline break-all"
                  >
                    {createdSheetUrl}
                  </a>
                </div>
              )}
            </form>
          </section>
        </PanelErrorBoundary>

        <PanelErrorBoundary panelName="Tenant Directory">
          <section>
            <h2 className="font-display text-lg font-semibold">
              Registered Venues ({tenants.length})
            </h2>
            <div className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              {tenants.map((t) => (
                <div key={t.slug} className="space-y-3 px-4 py-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">{t.restaurantName}</span>
                        <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                          /{t.slug}
                        </span>
                        <span
                          className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-semibold uppercase ${
                            t.status === "active"
                              ? "bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                              : "bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          }`}
                        >
                          {t.status}
                        </span>
                      </div>
                      <p className="font-mono-tabular mt-1 text-xs text-[var(--text-secondary)]">
                        Sheet: {t.sheetId} · Pool: {t.saPoolKey} · Plan: {t.plan} · DLQ: {t.dlqCount}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {t.sampleQrUrl && (
                        <a
                          href={t.sampleQrUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold text-[var(--text-primary)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                          QR Menu
                        </a>
                      )}
                      <Link
                        href={`/r/${t.slug}/admin`}
                        className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                      >
                        Admin
                      </Link>
                      {t.sheetId !== "local" && !t.sheetId.startsWith("demo-") && (
                        <a
                          href={`https://docs.google.com/spreadsheets/d/${t.sheetId}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                        >
                          <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                          Sheet
                        </a>
                      )}
                      {setupStatus?.sheetsConfigured && !t.sheetId.startsWith("demo-") && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSheetSlug(editingSheetSlug === t.slug ? null : t.slug);
                            setEditingSheetId(t.sheetId === "local" ? "" : t.sheetId);
                          }}
                          className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                        >
                          Attach Sheet
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy === `rst-${t.slug}`}
                        onClick={() => void issueResetLink(t.slug)}
                        className="press-feedback inline-flex min-h-[38px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-2.5 text-xs font-semibold"
                      >
                        <KeyRound className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Reset Admin PIN
                      </button>
                      <button
                        type="button"
                        disabled={busy === `st-${t.slug}`}
                        onClick={() => void toggleStatus(t)}
                        className="press-feedback min-h-[38px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
                      >
                        {t.status === "active" ? "Suspend" : "Activate"}
                      </button>
                    </div>
                  </div>

                  {editingSheetSlug === t.slug && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
                      <input
                        type="text"
                        value={editingSheetId}
                        onChange={(e) => setEditingSheetId(e.target.value)}
                        placeholder="Google Sheet ID"
                        className="font-mono-tabular min-h-[40px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy === `sheet-${t.slug}`}
                        onClick={() => void saveTenantSheetLink(t.slug)}
                        className="min-h-[40px] rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-contrast)]"
                      >
                        Save & Push Schema
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </PanelErrorBoundary>
      </main>
    </div>
  );
}
