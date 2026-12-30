import Link from "next/link";
import { ArrowRight, Building2, ChefHat, Plus, QrCode, ShieldCheck, Users } from "lucide-react";
import { HomeWorkspaceLauncher } from "@/components/HomeWorkspaceLauncher";
import { isGoogleSheetsConfigured } from "@/lib/sheets/pool";
import { signTableQr } from "@/lib/security/qr-hmac";
import { listTenants } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, isDemoTenant } from "@/lib/sheets/venue-service";

export const dynamic = "force-dynamic";

interface VenueSummaryLink {
  slug: string;
  name: string;
  sheetMode: string;
  sampleQrHref: string;
  sampleTableLabel: string;
}

export default async function HomePage() {
  const allTenants = await listTenants(true).catch(() => []);
  const activeReal = allTenants.filter((t) => !isDemoTenant(t) && t.status === "active");
  const demoTenant = allTenants.find((t) => isDemoTenant(t) && t.status === "active");

  const realSummaries: VenueSummaryLink[] = await Promise.all(
    activeReal.slice(0, 8).map(async (t) => {
      const snap = await getVenueSnapshot(t.slug).catch(() => null);
      const firstTable = snap?.tables.find((tb) => tb.active);
      const sampleQrHref =
        snap && firstTable
          ? `/r/${t.slug}/t/${encodeURIComponent(firstTable.tableId)}?sig=${signTableQr(
              snap.config.qrSecret,
              t.slug,
              firstTable.tableId,
              firstTable.qrVersion,
            )}`
          : "";
      return {
        slug: t.slug,
        name: snap?.config.restaurantName || t.restaurantName,
        sheetMode: t.sheetId === "local" ? "Local Server Store" : "Google Sheets Sync",
        sampleQrHref,
        sampleTableLabel: firstTable?.label || "",
      };
    }),
  );

  let demoLinks: { label: string; zone: string; type: string; href: string }[] = [];
  if (demoTenant) {
    const snap = await getVenueSnapshot(demoTenant.slug).catch(() => null);
    if (snap) {
      demoLinks = snap.tables
        .filter((t) => t.active)
        .slice(0, 2)
        .map((t) => {
          const sig = signTableQr(snap.config.qrSecret, demoTenant.slug, t.tableId, t.qrVersion);
          return {
            label: t.label,
            zone: t.zone,
            type: t.type,
            href: `/r/${demoTenant.slug}/t/${encodeURIComponent(t.tableId)}?sig=${sig}`,
          };
        });
    }
  }

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
    <main className="animate-enter mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12 text-start">
      <header className="border-b border-[var(--border-subtle)] pb-6">
        <p className="text-xs font-semibold tracking-wider text-[var(--text-muted)] uppercase">
          Hospitality Ordering & Service Platform
        </p>
        <h1 className="font-display mt-2 text-3xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-4xl">
          Table & Room QR Ordering
        </h1>
        <p className="mt-2 max-w-2xl text-base text-[var(--text-secondary)]">
          Multi-tenant dining table & hotel room service, live waiter dispatch, kitchen display,
          payments, thermal KOT printing, and Google Sheets sync.
        </p>
      </header>

      {realSummaries.length === 0 ? (
        <section className="mt-8 border-b border-[var(--border-subtle)] pb-8">
          <h2 className="font-display text-xl font-semibold text-[var(--text-primary)]">
            Set Up Your First Restaurant or Hotel
          </h2>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">
            Create your venue workspace, configure your tables or hotel rooms, choose local durable
            storage or Google Sheets ({isGoogleSheetsConfigured() ? "Sheets API connected" : "Sheets optional"}),
            and set private role PINs for Admin, Waiters, and Kitchen.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/setup"
              className="press-feedback inline-flex min-h-[48px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-contrast)]"
            >
              <Plus className="h-4 w-4" strokeWidth={2} />
              <span>Set Up Restaurant / Hotel</span>
            </Link>
            <Link
              href="/vendor"
              className="press-feedback inline-flex min-h-[48px] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-sm font-semibold text-[var(--text-primary)]"
            >
              <Building2 className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
              <span>Vendor SaaS Console</span>
            </Link>
          </div>
        </section>
      ) : (
        <section className="mt-8 border-b border-[var(--border-subtle)] pb-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Active Venues ({realSummaries.length})
            </h2>
            <Link
              href="/vendor"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
            >
              <Building2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Manage Venues in Vendor Console</span>
            </Link>
          </div>

          <div className="mt-4 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 backdrop-blur-sm">
            {realSummaries.map((v) => (
              <div
                key={v.slug}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-4"
              >
                <div>
                  <div className="text-base font-semibold text-[var(--text-primary)]">{v.name}</div>
                  <div className="font-mono-tabular mt-0.5 text-xs text-[var(--text-muted)]">
                    /{v.slug} · {v.sheetMode}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {v.sampleQrHref && (
                    <Link
                      href={v.sampleQrHref}
                      className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 text-xs font-semibold"
                    >
                      <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                      <span>{v.sampleTableLabel || "QR Menu"}</span>
                    </Link>
                  )}
                  <Link
                    href={`/r/${v.slug}/staff`}
                    className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
                  >
                    <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Waiter</span>
                  </Link>
                  <Link
                    href={`/r/${v.slug}/kitchen`}
                    className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
                  >
                    <ChefHat className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Kitchen</span>
                  </Link>
                  <Link
                    href={`/r/${v.slug}/admin`}
                    className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-contrast)]"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Admin</span>
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-8 border-b border-[var(--border-subtle)] pb-8">
        <div>
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            Open Staff, Kitchen, or Admin Console by Slug
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Staff authenticate directly inside each console with their role PIN.
          </p>
        </div>
        <HomeWorkspaceLauncher />
      </section>

      {demoTenant && demoLinks.length > 0 && (
        <section className="mt-8 text-start">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Sandbox Environment Enabled (ENABLE_DEMO_TENANT=true)
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {demoLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)]"
              >
                <QrCode className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {demoTenant.restaurantName} · {item.label}
                </span>
                <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              </Link>
            ))}
            <Link
              href={`/r/${demoTenant.slug}/staff`}
              className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-secondary)]"
            >
              Waiter
            </Link>
            <Link
              href={`/r/${demoTenant.slug}/kitchen`}
              className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-secondary)]"
            >
              Kitchen
            </Link>
            <Link
              href={`/r/${demoTenant.slug}/admin`}
              className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 text-xs font-medium text-[var(--text-secondary)]"
            >
              Admin
            </Link>
          </div>
        </section>
      )}
    </main>
    </div>
  );
}
