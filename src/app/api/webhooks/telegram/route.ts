import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import {
  processTelegramUpdate,
  type TelegramUpdate,
} from "@/lib/notifications/telegram-handler";
import { timingSafeEqualStr } from "@/lib/security/crypto";

export async function POST(req: NextRequest) {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const presentedSecret = req.headers.get("x-telegram-bot-api-secret-token")?.trim() ?? "";
  if (!expectedSecret || !timingSafeEqualStr(presentedSecret, expectedSecret)) {
    return apiError(401, "INVALID_TELEGRAM_SECRET", "Unauthorized Telegram webhook.");
  }

  let body: TelegramUpdate;
  try {
    body = (await req.json()) as TelegramUpdate;
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const res = await processTelegramUpdate(body);
  return NextResponse.json({ ok: true, ...(res.expired ? { expired: true } : {}) });
}
