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

  if (await getStore().hasFeedback(slug, orderId)) {
    return apiError(409, "FEEDBACK_EXISTS", "Feedback already submitted for this order.");
  }

  const order = await getOrderById(tenant, orderId);
  if (!order) return apiError(404, "ORDER_NOT_FOUND", "Order not found.");

  const record: FeedbackRecord = {
    feedbackId: `FB-${Date.now()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    createdAt: new Date().toISOString(),
    orderId,
    tableId: order.tableId,
    rating,
    comment,
  };

  await createFeedbackRecord(tenant, record);
  return NextResponse.json({ ok: true, feedbackId: record.feedbackId }, { status: 201 });
}
