import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { normalizeHexColor } from "@/lib/domain/contrast";
import { PaymentModeEnum, PaymentProviderEnum } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { encryptSecret, hashPin } from "@/lib/security/crypto";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot, saveVenueTabUpdate } from "@/lib/sheets/venue-service";

const SettingsPatchSchema = z.object({
  restaurantName: z.string().trim().min(2).max(80).optional(),
  tagline: z.string().trim().max(120).optional(),
  logoUrl: z.string().trim().max(500).optional(),
  brandColor: z.string().trim().optional(),
  gstNumber: z.string().trim().max(30).optional(),
  currencySymbol: z.string().trim().min(1).max(6).optional(),
  currencyCode: z.string().trim().min(3).max(4).optional(),
  timezone: z.string().trim().min(3).max(64).optional(),
  supportedLocales: z.array(z.string().trim().min(2).max(10)).min(1).max(10).optional(),
  taxPercent: z.number().min(0).max(40).optional(),
  serviceChargePercent: z.number().min(0).max(25).optional(),
  isOpen: z.boolean().optional(),
  roomServiceEnabled: z.boolean().optional(),
  groupTableView: z.boolean().optional(),
  waiterCooldownSec: z.number().int().min(10).max(600).optional(),
  autoPrintKot: z.boolean().optional(),
  paymentMode: PaymentModeEnum.optional(),
  payBeforeKitchen: z.boolean().optional(),
  paymentProvider: PaymentProviderEnum.optional(),
  paymentKeyId: z.string().trim().max(120).optional(),
  paymentSecretPlain: z.string().trim().max(200).optional(),
  paymentWebhookSecretPlain: z.string().trim().max(200).optional(),
  upiVpa: z.string().trim().max(80).optional(),
  upiQrUrl: z.string().trim().max(500).optional(),
  telegramChatId: z.string().trim().max(64).optional(),
  telegramKitchenChatId: z.string().trim().max(64).optional(),
  telegramWaiterChatId: z.string().trim().max(64).optional(),
  telegramEnabled: z.boolean().optional(),
  staffPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  kitchenPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  adminPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
});

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = SettingsPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Invalid settings payload.", {
      details: parsed.error.flatten(),
    });
  }

  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");

  const d = parsed.data;
  const nextConfig = {
    ...snapshot.config,
    ...(d.restaurantName !== undefined ? { restaurantName: d.restaurantName } : {}),
    ...(d.tagline !== undefined ? { tagline: d.tagline } : {}),
    ...(d.logoUrl !== undefined ? { logoUrl: d.logoUrl } : {}),
    ...(d.brandColor !== undefined
      ? { brandColor: normalizeHexColor(d.brandColor, snapshot.config.brandColor) }
      : {}),
    ...(d.gstNumber !== undefined ? { gstNumber: d.gstNumber } : {}),
    ...(d.currencySymbol !== undefined ? { currencySymbol: d.currencySymbol } : {}),
    ...(d.currencyCode !== undefined ? { currencyCode: d.currencyCode.toUpperCase() } : {}),
    ...(d.timezone !== undefined ? { timezone: d.timezone } : {}),
    ...(d.supportedLocales !== undefined ? { supportedLocales: d.supportedLocales } : {}),
    ...(d.taxPercent !== undefined ? { taxPercent: d.taxPercent } : {}),
    ...(d.serviceChargePercent !== undefined
      ? { serviceChargePercent: d.serviceChargePercent }
      : {}),
    ...(d.isOpen !== undefined ? { isOpen: d.isOpen } : {}),
    ...(d.roomServiceEnabled !== undefined ? { roomServiceEnabled: d.roomServiceEnabled } : {}),
    ...(d.groupTableView !== undefined ? { groupTableView: d.groupTableView } : {}),
    ...(d.waiterCooldownSec !== undefined ? { waiterCooldownSec: d.waiterCooldownSec } : {}),
    ...(d.autoPrintKot !== undefined ? { autoPrintKot: d.autoPrintKot } : {}),
    ...(d.paymentMode !== undefined ? { paymentMode: d.paymentMode } : {}),
    ...(d.payBeforeKitchen !== undefined ? { payBeforeKitchen: d.payBeforeKitchen } : {}),
    ...(d.paymentProvider !== undefined ? { paymentProvider: d.paymentProvider } : {}),
    ...(d.paymentKeyId !== undefined ? { paymentKeyId: d.paymentKeyId } : {}),
    ...(d.paymentSecretPlain ? { paymentSecretEnc: encryptSecret(d.paymentSecretPlain) } : {}),
    ...(d.paymentWebhookSecretPlain
      ? { paymentWebhookSecretEnc: encryptSecret(d.paymentWebhookSecretPlain) }
      : {}),
    ...(d.upiVpa !== undefined ? { upiVpa: d.upiVpa } : {}),
    ...(d.upiQrUrl !== undefined ? { upiQrUrl: d.upiQrUrl } : {}),
    ...(d.telegramChatId !== undefined ? { telegramChatId: d.telegramChatId } : {}),
    ...(d.telegramKitchenChatId !== undefined
      ? { telegramKitchenChatId: d.telegramKitchenChatId }
      : {}),
    ...(d.telegramWaiterChatId !== undefined
      ? { telegramWaiterChatId: d.telegramWaiterChatId }
      : {}),
    ...(d.telegramEnabled !== undefined ? { telegramEnabled: d.telegramEnabled } : {}),
    ...(d.staffPin ? { staffPinHash: hashPin(d.staffPin) } : {}),
    ...(d.kitchenPin ? { kitchenPinHash: hashPin(d.kitchenPin) } : {}),
    ...(d.adminPin ? { adminPinHash: hashPin(d.adminPin) } : {}),
  };

  await saveVenueTabUpdate(tenant, { config: nextConfig });
  return NextResponse.json({ ok: true });
}
