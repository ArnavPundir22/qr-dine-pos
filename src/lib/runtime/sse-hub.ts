import { getStore } from "./index";
import type { SSEEventPayload } from "./store";

interface ClientStream {
  channel: string;
  send: (event: string, data: unknown) => void;
  close: () => void;
}

class SSEHub {
  private clients = new Set<ClientStream>();
  private unsubStore: (() => void) | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatCallbacks = new Set<() => void>();

  private ensureSubscribed() {
    if (this.unsubStore) return;
    const store = getStore();
    this.unsubStore = store.subscribeEvents((payload) => {
      for (const client of this.clients) {
        if (client.channel === payload.channel) {
          client.send(payload.event, payload.data);
        }
      }
    });
    this.keepaliveTimer = setInterval(() => {
      for (const fn of this.heartbeatCallbacks) {
        try {
          fn();
        } catch {
          // Ignore individual client write failures
        }
      }
      if (getStore().mode === "redis") {
        const channels = new Set<string>();
        for (const c of this.clients) {
          if (c.channel.startsWith("staff:")) channels.add(c.channel);
        }
        for (const ch of channels) {
          void getStore().setJson(`sse_sub:${ch}`, true, 70).catch(() => {});
        }
      }
    }, 25_000);
    if (typeof this.keepaliveTimer.unref === "function") {
      this.keepaliveTimer.unref();
    }
  }

  async publish(channel: string, event: string, data: unknown): Promise<void> {
    const payload: SSEEventPayload = { channel, event, data };
    await getStore().publishEvent(payload);
  }

  hasSubscribers(channelPrefix: string): boolean {
    for (const c of this.clients) {
      if (c.channel.startsWith(channelPrefix)) return true;
    }
    return false;
  }

  async hasClusterSubscribers(channel: string): Promise<boolean> {
    if (this.hasSubscribers(channel)) return true;
    const store = getStore();
    if (store.mode !== "redis") return false;
    return Boolean(await store.getJson<boolean>(`sse_sub:${channel}`));
  }

  createResponse(channel: string, initialPayload: unknown, signal?: AbortSignal): Response {
    this.ensureSubscribed();
    const encoder = new TextEncoder();

    let cleanup: () => void = () => {};

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const writeRaw = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };

        const client: ClientStream = {
          channel,
          send: (event, data) => {
            writeRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          },
          close: () => {
            writeRaw(`event: server_restart\ndata: ${JSON.stringify({ retryMs: 3000 })}\n\n`);
            try {
              controller.close();
            } catch {
              // Already closed
            }
            cleanup();
          },
        };

        const keepalive = () => {
          writeRaw(": keepalive\n\n");
        };

        cleanup = () => {
          this.clients.delete(client);
          this.heartbeatCallbacks.delete(keepalive);
          signal?.removeEventListener("abort", cleanup);
        };

        this.clients.add(client);
        this.heartbeatCallbacks.add(keepalive);
        signal?.addEventListener("abort", cleanup);
        const activeStore = getStore();
        if (channel.startsWith("staff:") && activeStore.mode === "redis") {
          void activeStore.setJson(`sse_sub:${channel}`, true, 70).catch(() => {});
        }

        writeRaw(`retry: 3000\n`);
        client.send("connected", initialPayload);
      },
      cancel: () => {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  closeAllForShutdown(): void {
    for (const client of [...this.clients]) {
      client.close();
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}

const globalForSSE = globalThis as unknown as { __qrDineSSEHub?: SSEHub };

export function getSSEHub(): SSEHub {
  if (!globalForSSE.__qrDineSSEHub) {
    globalForSSE.__qrDineSSEHub = new SSEHub();
  }
  return globalForSSE.__qrDineSSEHub;
}
