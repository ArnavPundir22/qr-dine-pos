/**
 * Optional local ESC/POS thermal KOT print agent.
 * Usage:
 *   APP_URL=https://order.yourdomain.com VENUE_SLUG=spice-garden PRINT_AGENT_TOKEN=pat_... PRINTER_HOST=192.168.1.50 PRINTER_PORT=9100 npm run print-agent
 */
import net from "node:net";

const APP_URL = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
const SLUG = process.env.VENUE_SLUG || "saffron-courtyard";
const TOKEN = process.env.PRINT_AGENT_TOKEN || "";
const PRINTER_HOST = process.env.PRINTER_HOST || "";
const PRINTER_PORT = Number(process.env.PRINTER_PORT || "9100");

if (!TOKEN) {
  console.error("Missing PRINT_AGENT_TOKEN environment variable.");
  process.exit(1);
}

async function sendToThermalPrinter(escPos: Buffer): Promise<void> {
  if (!PRINTER_HOST) {
    console.log("[PRINT-AGENT DRY-RUN ESC/POS]", escPos.toString("utf8"));
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: PRINTER_HOST, port: PRINTER_PORT }, () => {
      socket.write(escPos, () => {
        socket.end();
        resolve();
      });
    });
    socket.on("error", reject);
    socket.setTimeout(5000, () => {
      socket.destroy(new Error("Printer connection timed out"));
    });
  });
}

async function handleKotEvent(orderId: string) {
  const headers = { Authorization: `Bearer ${TOKEN}` };
  const kotRes = await fetch(`${APP_URL}/api/r/${SLUG}/staff/orders/${orderId}/kot`, { headers });
  if (!kotRes.ok) {
    console.error(`Failed to fetch KOT for ${orderId}: ${kotRes.status}`);
    return;
  }
  const payload = (await kotRes.json()) as { escPosBase64: string };
  await sendToThermalPrinter(Buffer.from(payload.escPosBase64, "base64"));

  const ackRes = await fetch(`${APP_URL}/api/r/${SLUG}/staff/orders/${orderId}/kot-ack`, {
    method: "POST",
    headers,
  });
  if (!ackRes.ok) {
    console.error(`Printed KOT for ${orderId}, but kot-ack failed: HTTP ${ackRes.status}`);
    return;
  }
  console.log(`Printed and acknowledged KOT for ${orderId}`);
}

async function connectLoop() {
  while (true) {
    try {
      const res = await fetch(`${APP_URL}/api/r/${SLUG}/staff/print-stream`, {
        headers: { Authorization: `Bearer ${TOKEN}`, Accept: "text/event-stream" },
      });
      if (!res.ok || !res.body) {
        console.error(`Print stream error: HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      console.log(`Connected to ${APP_URL}/api/r/${SLUG}/staff/print-stream`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split("\n\n");
        buf = chunks.pop() || "";

        for (const chunk of chunks) {
          const lines = chunk.split("\n");
          const eventLine = lines.find((l) => l.startsWith("event:"));
          const dataLine = lines.find((l) => l.startsWith("data:"));
          if (eventLine?.slice(6).trim() === "print.kot" && dataLine) {
            try {
              const data = JSON.parse(dataLine.slice(5).trim()) as { orderId?: string };
              if (data.orderId) await handleKotEvent(data.orderId);
            } catch (parseErr) {
              console.error("Malformed print.kot event payload:", (parseErr as Error).message);
            }
          }
        }
      }
    } catch (err) {
      console.error("Print stream disconnected:", (err as Error).message);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

void connectLoop();
