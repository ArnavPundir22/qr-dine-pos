import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import type { DiscoveredTelegramChat } from "@/lib/notifications/telegram-handler";
import { getStore } from "@/lib/runtime";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { readObservedTelegramChats } from "@/lib/sheets/local-store";
import { getVenueSnapshot } from "@/lib/sheets/venue-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const [storeChats, snapshot] = await Promise.all([
    getStore().getJson<DiscoveredTelegramChat[]>("tg:recent_chats"),
    getVenueSnapshot(slug),
  ]);
  const diskChats = readObservedTelegramChats<DiscoveredTelegramChat>();

  const byId = new Map<string, DiscoveredTelegramChat>();
  for (const c of [...diskChats, ...(storeChats ?? [])]) {
    byId.set(c.chatId, c);
  }

  // Ensure already-configured group IDs also show in the list
  const configuredPairs: [string | undefined, string][] = [
    [snapshot?.config.telegramChatId, "Configured Primary Group"],
    [snapshot?.config.telegramKitchenChatId, "Configured Kitchen Group"],
    [snapshot?.config.telegramWaiterChatId, "Configured Waiter Group"],
  ];
  for (const [id, fallbackTitle] of configuredPairs) {
    const clean = (id || "").trim();
    if (clean && !byId.has(clean)) {
      byId.set(clean, {
        chatId: clean,
        title: fallbackTitle,
        type: "group",
        lastSeenAt: "",
      });
    }
  }

  return NextResponse.json({ chats: [...byId.values()] });
}
