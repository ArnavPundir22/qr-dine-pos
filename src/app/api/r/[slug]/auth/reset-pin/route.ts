import { NextResponse, type NextRequest } from "next/server";
import { ResetPinSchema } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { hashPin } from "@/lib/security/crypto";
import { verifyOriginHeader } from "@/lib/security/csrf";
import { consumeOneTimeResetToken } from "@/lib/security/reset-links";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, saveVenueTabUpdate } from "@/lib/sheets/venue-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyOriginHeader(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid request origin.");
  }
  const { slug } = await context.params;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = ResetPinSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid input.");
  }

  const tenant = await resolveTenant(slug);
  const snapshot = await getVenueSnapshot(slug);
  if (!tenant || !snapshot) {
    return apiError(404, "TENANT_NOT_FOUND", "Restaurant not found.");
  }

  const consumed = await consumeOneTimeResetToken(parsed.data.token, slug);
  if (!consumed || consumed.slug !== slug) {
    return apiError(410, "TOKEN_USED_OR_EXPIRED", "Reset link has expired or was already used.");
  }

  const newHash = hashPin(parsed.data.newPin);
  const role = consumed.role;
  const updatedConfig = {
    ...snapshot.config,
    ...(role === "admin" ? { adminPinHash: newHash } : {}),
    ...(role === "kitchen" ? { kitchenPinHash: newHash } : {}),
    ...(role === "staff" ? { staffPinHash: newHash } : {}),
  };

  await saveVenueTabUpdate(tenant, { config: updatedConfig });
  return NextResponse.json({ ok: true, role });
}
