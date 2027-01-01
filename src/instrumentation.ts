export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [
      { startTelegramPollerIfLocal },
      { startKeepaliveIfConfigured },
      { getWriteQueue },
    ] = await Promise.all([
      import("@/lib/notifications/telegram-poller"),
      import("@/lib/runtime/keepalive"),
      import("@/lib/sheets/write-queue"),
    ]);
    getWriteQueue().init();
    startTelegramPollerIfLocal();
    startKeepaliveIfConfigured();
  }
}
