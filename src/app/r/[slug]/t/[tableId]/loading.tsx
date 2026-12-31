export default function CustomerTableLoading() {
  return (
    <div className="bg-hospitality-dining min-h-dvh pb-24">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 lg:px-6">
          <div className="flex items-center gap-3">
            <div className="pos-skeleton-card pos-skeleton-shimmer h-10 w-10 rounded-[var(--radius-sm)] bg-[var(--bg-surface)]" />
            <div className="space-y-2">
              <div className="pos-skeleton-card pos-skeleton-shimmer h-4 w-36 rounded bg-[var(--bg-surface)]" />
              <div className="pos-skeleton-card pos-skeleton-shimmer h-3 w-24 rounded bg-[var(--bg-subtle)]" />
            </div>
          </div>
          <div className="pos-skeleton-card pos-skeleton-shimmer h-9 w-28 rounded-[var(--radius-pill)] bg-[var(--bg-surface)]" />
        </div>
        <div className="pos-progress-bar relative h-0.5 w-full overflow-hidden bg-[var(--border-subtle)]" />
      </header>

      <div className="mx-auto max-w-[1440px] px-4 pt-5 lg:flex lg:gap-6 lg:px-6">
        <aside className="hidden w-64 shrink-0 space-y-2.5 lg:block">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              style={{ animationDelay: `${idx * 55}ms` }}
              className="pos-skeleton-card pos-skeleton-shimmer flex h-14 items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3"
            >
              <div className="h-9 w-9 shrink-0 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]" />
              <div className="h-3.5 w-24 rounded bg-[var(--bg-subtle)]" />
            </div>
          ))}
        </aside>

        <main className="min-w-0 flex-1 space-y-5">
          <div className="pos-skeleton-card pos-skeleton-shimmer h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                style={{ animationDelay: `${idx * 65}ms` }}
                className="pos-skeleton-card pos-skeleton-shimmer overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              >
                <div className="aspect-[16/10] w-full bg-[var(--bg-subtle)]" />
                <div className="space-y-2 p-4">
                  <div className="h-4 w-3/4 rounded bg-[var(--bg-subtle)]" />
                  <div className="h-3 w-1/2 rounded bg-[var(--bg-elevated)]" />
                </div>
              </div>
            ))}
          </div>
        </main>

        <aside className="hidden w-[340px] shrink-0 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:block xl:w-[370px]">
          <div className="pos-skeleton-card pos-skeleton-shimmer h-6 w-36 rounded bg-[var(--bg-subtle)]" />
          <div className="mt-4 space-y-3">
            <div className="pos-skeleton-card pos-skeleton-shimmer h-16 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)]" />
            <div className="pos-skeleton-card pos-skeleton-shimmer h-16 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)]" />
          </div>
        </aside>
      </div>
    </div>
  );
}
