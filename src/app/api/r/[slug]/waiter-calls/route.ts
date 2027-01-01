import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { WaiterCallCreateSchema, type WaiterCallRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { dispatchWaiterCallAlerts } from "@/lib/notifications/dispatcher";
import { getStore } from "@/lib/runtime";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { verifyTableQr } from "@/lib/security/qr-hmac";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { formatLocalDate } from "@/lib/sheets/parser";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { createWaiterCallRecord, getVenueSnapshot } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`call:${slug}:${ip}`, 60, 15);
  if (!rl.allowed) {
    return apiError(429, "RATE_LIMITED", "Too many service requests.", {
      retryAfterSec: rl.retryAfterSec,
    });
  }

  const idemKey = req.headers.get("idempotency-key")?.trim();
  if (!idemKey || idemKey.length < 8) {
    return apiError(400, "MISSING_IDEMPOTENCY_KEY", "Idempotency-Key header is required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON body.");
  }

  const parsed = WaiterCallCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid waiter call request.", {
      details: parsed.error.flatten(),
    });
  }

  const input = parsed.data;
  const store = getStore();
  const fullIdem = `waiter:${slug}:${input.tableId}:${idemKey}`;
  const cached = await store.getIdempotent<Record<string, unknown>>(fullIdem);
  if (cached) return NextResponse.json(cached, { status: 201 });

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");
  if (tenant.status !== "active") {
    return apiError(403, "TENANT_SUSPENDED", "Venue unavailable.");
  }

  const snapshot = await getVenueSnapshot(slug);
  if (!snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue unavailable.");

  const table = snapshot.tables.find((t) => t.tableId === input.tableId);
  if (!table || !table.active) {
    return apiError(404, "TABLE_INACTIVE", "This table or room is inactive.");
  }

  if (!verifyTableQr(snapshot.config.qrSecret, tenant.slug, table.tableId, table.qrVersion, input.sig)) {
    return apiError(403, "INVALID_QR_SIG", "Invalid QR signature.");
  }

  if (table.type === "room" && !snapshot.config.roomServiceEnabled) {
    return apiError(403, "ROOM_SERVICE_DISABLED", "In-room ordering is currently paused.");
  }

  let outcome:
    | { kind: "replay"; body: Record<string, unknown> }
    | { kind: "cooldown"; remainingSec: number }
    | { kind: "created"; body: Record<string, unknown>; call: WaiterCallRecord };

  try {
    outcome = await store.withLock(`idem:${fullIdem}`, 15_000, async () => {
      const hit = await store.getIdempotent<Record<string, unknown>>(fullIdem);
      if (hit) return { kind: "replay", body: hit };

      const cooldown = await store.checkAndSetCooldown(
        `waiter:${tenant.slug}:${table.tableId}:${input.requestType}`,
        snapshot.config.waiterCooldownSec,
      );
      if (!cooldown.allowed) {
        return { kind: "cooldown", remainingSec: cooldown.remainingSec };
      }

      const nowIso = new Date().toISOString();
      const dateCompact = formatLocalDate(nowIso, snapshot.config.timezone).replace(/-/g, "");
      const suffix = crypto.randomBytes(2).toString("hex").toUpperCase();

      const call: WaiterCallRecord = {
        callId: `CALL-${dateCompact}-${suffix}`,
        createdAt: nowIso,
        tableId: table.tableId,
        tableLabel: `${table.label} (${table.zone})`,
        requestType: input.requestType,
        note: input.note,
        status: "open",
        handledBy: "",
        resolvedAt: "",
      };

      await createWaiterCallRecord(tenant, call);

      const resBody = {
        callId: call.callId,
        status: call.status,
        tableLabel: call.tableLabel,
        requestType: call.requestType,
        cooldownSec: snapshot.config.waiterCooldownSec,
      };

      await store.setIdempotent(fullIdem, resBody, 900);
      return { kind: "created", body: resBody, call };
    });
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (outcome.kind === "replay") {
    return NextResponse.json(outcome.body, { status: 201 });
  }
  if (outcome.kind === "cooldown") {
    return apiError(
      429,
      "WAITER_COOLDOWN",
      `Staff already notified. Please wait ${outcome.remainingSec}s before sending the same request again.`,
      { retryAfterSec: outcome.remainingSec },
    );
  }

  await getSSEHub().publish(`staff:${tenant.slug}`, "call.created", outcome.call);
  dispatchWaiterCallAlerts(tenant.slug, snapshot.config, outcome.call);

  return NextResponse.json(outcome.body, { status: 201 });
}
