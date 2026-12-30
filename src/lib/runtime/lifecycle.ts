import { getSSEHub } from "./sse-hub";

type DrainHook = () => Promise<void>;

class LifecycleManager {
  private shuttingDown = false;
  private hooks = new Set<DrainHook>();
  private registered = false;

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  onShutdown(hook: DrainHook): () => void {
    this.registerSignals();
    this.hooks.add(hook);
    return () => {
      this.hooks.delete(hook);
    };
  }

  registerSignals(): void {
    if (this.registered || typeof process === "undefined") return;
    this.registered = true;

    const handleSignal = async () => {
      if (this.shuttingDown) return;
      this.shuttingDown = true;

      getSSEHub().closeAllForShutdown();

      const drainAll = Promise.allSettled([...this.hooks].map((h) => h()));
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, 8000));
      await Promise.race([drainAll, timeout]);
      process.exit(0);
    };

    process.once("SIGTERM", () => void handleSignal());
    process.once("SIGINT", () => void handleSignal());
  }
}

const globalForLifecycle = globalThis as unknown as { __qrDineLifecycle?: LifecycleManager };

export function getLifecycle(): LifecycleManager {
  if (!globalForLifecycle.__qrDineLifecycle) {
    globalForLifecycle.__qrDineLifecycle = new LifecycleManager();
  }
  return globalForLifecycle.__qrDineLifecycle;
}
