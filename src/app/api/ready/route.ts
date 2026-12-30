import { NextResponse } from "next/server";
import { getStore } from "@/lib/runtime";
import { getLifecycle } from "@/lib/runtime/lifecycle";
import { getOldestDlqAgeSec } from "@/lib/sheets/dlq";
import { getSheetsHealthStatus } from "@/lib/sheets/pool";

export async function GET() {
  if (getLifecycle().isShuttingDown()) {
    return NextResponse.json({ ok: false, reason: "shutting_down" }, { status: 503 });
  }

  const [storeOk, oldestDlqAgeSec] = await Promise.all([
    getStore().ping(),
    getOldestDlqAgeSec(),
  ]);
  const sheetsHealth = getSheetsHealthStatus();

  const dlqStuck = oldestDlqAgeSec > 120;
  const ok = storeOk && sheetsHealth.ok && !dlqStuck;

  return NextResponse.json(
    {
      ok,
      storeMode: getStore().mode,
      storeOk,
      sheetsOk: sheetsHealth.ok,
      oldestDlqAgeSec,
    },
    { status: ok ? 200 : 503 },
  );
}
