import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { FeedbackCreateSchema, type FeedbackRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { getStore } from "@/lib/runtime";
import { verifyTrackerToken } from "@/lib/security/qr-hmac";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import {
  createFeedbackRecord,
  getOrderById,
  getVenueSnapshot,
} from "@/lib/sheets/venue-service";
import { BackpressureError } from "@/lib/sheets/write-queue";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON body.");
  }

  const parsed = FeedbackCreateSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid feedback input.", {
      details: parsed.error.flatten(),
    });
  }

  const { orderId, trackerToken, rating, comment } = parsed.data;
  if (!verifyTrackerToken(orderId, slug, trackerToken)) {
    return apiError(403, "INVALID_TRACKER_TOKEN", "Invalid tracker token.");
  }

  const tenant = await resolveTenant(slug);
  if (!tenant) return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");

  // Ensure Feedback!C2:C cold-boot deduplication is warmed before checking
  await getVenueSnapshot(slug);

  const order = await getOrderById(tenant, orderId);
  if (!order) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");

  const store = getStore();
  let outcome:
    | { duplicate: true }
    | { duplicate: false; feedbackId: string };

  try {
    outcome = await store.withLock(`fb:order:${slug}:${orderId}`, 15_000, async () => {
      if (await store.hasFeedback(slug, orderId)) {
        return { duplicate: true };
      }

      const record: FeedbackRecord = {
        feedbackId: `FB-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        createdAt: new Date().toISOString(),
        orderId,
        tableId: order.tableId,
        rating,
        comment,
      };

      await createFeedbackRecord(tenant, record);
      return { duplicate: false, feedbackId: record.feedbackId };
    });
  } catch (err) {
    if (err instanceof BackpressureError) {
      return apiError(429, "BACKPRESSURE_QUEUE_FULL", err.message, {
        retryAfterSec: err.retryAfterSec,
      });
    }
    throw err;
  }

  if (outcome.duplicate) {
    return apiError(409, "FEEDBACK_EXISTS", "Feedback already submitted for this order.");
  }
  return NextResponse.json({ ok: true, feedbackId: outcome.feedbackId }, { status: 201 });
}
