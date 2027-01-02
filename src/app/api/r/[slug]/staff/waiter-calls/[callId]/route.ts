import { NextResponse, type NextRequest } from "next/server";
import { WaiterCallPatchSchema } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { syncTelegramMessageStatus } from "@/lib/notifications/dispatcher";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { updateWaiterCallRecord } from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ slug: string; callId: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug, callId } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["staff", "admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Waiter or Admin PIN required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = WaiterCallPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid waiter call update.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  let claimedByOther: string | null = null;

  let updated;
  try {
    updated = await updateWaiterCallRecord(tenant, callId, (cur) => {
      if (
        parsed.data.status === "acknowledged" &&
        cur.status === "acknowledged" &&
        cur.handledBy &&
        cur.handledBy !== parsed.data.handledBy
      ) {
        claimedByOther = cur.handledBy;
        return cur;
      }
      return {
        ...cur,
        status: parsed.data.status,
        handledBy: cur.handledBy || parsed.data.handledBy,
        resolvedAt: parsed.data.status === "resolved" ? new Date().toISOString() : cur.resolvedAt,
      };
    });
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (!updated) return apiError(404, "CALL_NOT_FOUND", "Waiter call not found.");

  if (claimedByOther) {
    return NextResponse.json({
      ...updated,
      alreadyClaimedBy: claimedByOther,
    });
  }

  await getSSEHub().publish(`staff:${slug}`, "call.updated", updated);
  void syncTelegramMessageStatus({
    slug,
    kind: "call",
    targetId: updated.callId,
    statusLine: `${updated.status.toUpperCase()} (${updated.handledBy || "POS"})`,
    removeAction: updated.status === "acknowledged" ? "ack" : undefined,
    clearAllButtons: updated.status === "resolved",
  });
  return NextResponse.json(updated);
}
