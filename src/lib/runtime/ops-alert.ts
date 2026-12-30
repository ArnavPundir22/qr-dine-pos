let lastOpsAlertAt = 0;

export async function notifyOpsAlert(subject: string, details: Record<string, unknown>): Promise<void> {
  const webhookUrl = process.env.OPS_ALERT_WEBHOOK_URL?.trim();
  const now = Date.now();
  if (now - lastOpsAlertAt < 10 * 60 * 1000) return;
  lastOpsAlertAt = now;

  console.error(`[OPS_ALERT] ${subject}`, JSON.stringify(details));
  if (!webhookUrl) return;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[QR Dine Alert] ${subject}\n${JSON.stringify(details, null, 2)}`,
        timestamp: new Date(now).toISOString(),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Ops alert failure must never crash request handling
  }
}
