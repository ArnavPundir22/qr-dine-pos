import {
  dispatchPaymentDueAlert,
  getWaiterTelegramChatIds,
} from "@/lib/notifications/dispatcher";
import { getStore } from "@/lib/runtime";
import { getLifecycle } from "@/lib/runtime/lifecycle";
import { listTenants } from "@/lib/sheets/tenant-resolver";
import { getActiveOrdersAndCalls, getVenueSnapshot } from "@/lib/sheets/venue-service";
import { processTelegramUpdate, type TelegramUpdate } from "./telegram-handler";

const globalForPoller = globalThis as unknown as {
  __qrDineTgPollerStarted?: boolean;
};

export async function checkUnpaidServedOrdersForReminders(): Promise<void> {
  const store = getStore();
  const tenants = await listTenants();
  const now = Date.now();

  for (const tenant of tenants) {
    if (tenant.status !== "active") continue;
    try {
      const snap = await getVenueSnapshot(tenant.slug).catch(() => null);
      if (!snap?.config.telegramEnabled || getWaiterTelegramChatIds(snap.config).length === 0) {
        continue;
      }

      const { orders } = await getActiveOrdersAndCalls(tenant);
      for (const order of orders) {
        if (order.status !== "served" || order.paymentStatus !== "unpaid") continue;
        const updatedMs = Date.parse(order.updatedAt);
        if (Number.isNaN(updatedMs)) continue;
        const ageMs = now - updatedMs;
        // Remind once for recently served unpaid bills (15m to 2h old) without spamming historical test records
        if (ageMs < 15 * 60_000 || ageMs > 2 * 3600_000) continue;

        // Atomic SET NX EX cooldown deduplicates reminders safely across multi-pod Redis deployments
        const claim = await store.checkAndSetCooldown(`pay_reminded:${tenant.slug}:${order.orderId}`, 86400);
        if (!claim.allowed) continue;
        dispatchPaymentDueAlert(tenant.slug, snap.config, order, true);
      }
    } catch (err) {
      console.warn(`[tg-poller] Skipping reminder check for ${tenant.slug}:`, (err as Error)?.message ?? err);
    }
  }
}

function startUnpaidReminderScheduler(): void {
  const lifecycle = getLifecycle();
  const reminderTimer = setInterval(() => {
    if (!lifecycle.isShuttingDown()) {
      void checkUnpaidServedOrdersForReminders().catch(() => {});
    }
  }, 60_000);
  if (typeof reminderTimer.unref === "function") reminderTimer.unref();

  lifecycle.onShutdown(async () => {
    clearInterval(reminderTimer);
  });
}

async function runPollLoop(token: string) {
  let offset = 0;

  try {
    const whRes = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, {
      signal: AbortSignal.timeout(8000),
    });
    if (whRes.ok) {
      const wh = (await whRes.json()) as { result?: { url?: string } };
      if (wh.result?.url) {
        return;
      }
    }
  } catch {
    // Continue polling if webhook check fails transiently
  }

  const lifecycle = getLifecycle();
  const abortController = new AbortController();

  lifecycle.onShutdown(async () => {
    abortController.abort();
  });

  while (!lifecycle.isShuttingDown()) {
    try {
      const params = new URLSearchParams({
        timeout: "25",
        allowed_updates: JSON.stringify(["callback_query", "message", "my_chat_member"]),
      });
      if (offset > 0) params.set("offset", String(offset));

      const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?${params.toString()}`, {
        signal: abortController.signal,
      });

      if (res.status === 409) {
        return;
      }

      if (!res.ok) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }

      const data = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
      for (const update of data.result ?? []) {
        if (typeof update.update_id === "number") {
          offset = Math.max(offset, update.update_id + 1);
        }
        await processTelegramUpdate(update).catch(() => {});
      }
    } catch {
      if (lifecycle.isShuttingDown() || abortController.signal.aborted) {
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export function startTelegramPollerIfLocal(): void {
  if (globalForPoller.__qrDineTgPollerStarted) return;
  if (process.env.NODE_ENV === "test") return;

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;

  globalForPoller.__qrDineTgPollerStarted = true;
  // Always run unpaid served bill reminders even when Telegram webhook mode is active
  startUnpaidReminderScheduler();

  if (process.env.DISABLE_TELEGRAM_POLLING === "true") return;
  setTimeout(() => {
    void runPollLoop(token);
  }, 1500);
}
