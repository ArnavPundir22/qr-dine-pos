export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startTelegramPollerIfLocal }, { startKeepaliveIfConfigured }] = await Promise.all([
      import("@/lib/notifications/telegram-poller"),
      import("@/lib/runtime/keepalive"),
    ]);
    startTelegramPollerIfLocal();
    startKeepaliveIfConfigured();
  }
}
