import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { sendTelegramAlert } from "@/lib/notifications/telegram";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { resolveTenant } from "@/lib/sheets/tenant-resolver";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

const TestTelegramSchema = z.object({
  chatId: z.string().trim().max(64).optional(),
  kitchenChatId: z.string().trim().max(64).optional(),
  waiterChatId: z.string().trim().max(64).optional(),
});

export async function POST(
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

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!botToken) {
    return apiError(
      400,
      "TELEGRAM_NOT_CONFIGURED",
      "TELEGRAM_BOT_TOKEN is not set in .env. Add your @BotFather token and restart the server.",
    );
  }

  const raw = (await req.json().catch(() => ({}))) as unknown;
  const parsed = TestTelegramSchema.safeParse(raw);
  const body = parsed.success ? parsed.data : {};

  const [tenant, snapshot] = await Promise.all([resolveTenant(slug), getVenueSnapshot(slug)]);
  if (!tenant || !snapshot) {
    return apiError(404, "TENANT_NOT_FOUND", "Venue not found.");
  }

  const primary = (body.chatId ?? snapshot.config.telegramChatId ?? "").trim();
  const kitchen = (body.kitchenChatId ?? snapshot.config.telegramKitchenChatId ?? "").trim();
  const waiter = (body.waiterChatId ?? snapshot.config.telegramWaiterChatId ?? "").trim();

  const targetsByChat = new Map<string, string[]>();
  const addTarget = (id: string, roleLabel: string) => {
    if (!id) return;
    const list = targetsByChat.get(id) ?? [];
    list.push(roleLabel);
    targetsByChat.set(id, list);
  };
  addTarget(primary, "Primary (All Alerts)");
  if (kitchen) addTarget(kitchen, "Kitchen / Chef");
  if (waiter) addTarget(waiter, "Waiter / Billing");

  if (targetsByChat.size === 0) {
    return apiError(
      400,
      "CHAT_ID_REQUIRED",
      "Enter at least one Telegram Group Chat ID (e.g. -1001234567890) before sending a test alert.",
    );
  }

  try {
    const timestamp = new Date().toLocaleTimeString("en-US", {
      timeZone: snapshot.config.timezone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    const testedIds: string[] = [];
    for (const [id, roles] of targetsByChat.entries()) {
      await sendTelegramAlert({
        chatId: id,
        text: [
          `Test Alert — ${snapshot.config.restaurantName}`,
          `Assigned role(s): ${roles.join(" + ")}`,
          `Venue slug: ${slug} · Time: ${timestamp}`,
          `Telegram group delivery is connected.`,
        ].join("\n"),
      });
      testedIds.push(id);
    }

    return NextResponse.json({
      ok: true,
      chatId: testedIds[0],
      testedChatIds: testedIds,
      webhookConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim()),
    });
  } catch (err) {
    return apiError(
      400,
      "TELEGRAM_SEND_FAILED",
      (err as Error)?.message || "Failed to send Telegram test message.",
    );
  }
}
