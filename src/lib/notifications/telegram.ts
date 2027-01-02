import { getStore } from "@/lib/runtime";
import type { TelegramCallbackRecord } from "@/lib/runtime/store";
import { randomHex } from "@/lib/security/crypto";

export interface SentTelegramButtonRef {
  text: string;
  callback_data: string;
  action: TelegramCallbackRecord["action"];
}

export async function sendTelegramAlert(params: {
  chatId: string;
  text: string;
  buttons?: {
    label: string;
    slug: string;
    action: TelegramCallbackRecord["action"];
    targetId: string;
  }[];
}): Promise<{ messageId?: number; buttons: SentTelegramButtonRef[] }> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !params.chatId) return { buttons: [] };

  const store = getStore();
  const inlineRow: { text: string; callback_data: string }[] = [];
  const sentButtons: SentTelegramButtonRef[] = [];

  for (const btn of params.buttons ?? []) {
    // Opaque 15-byte cb:<12-char> token strictly under Telegram's 64-byte callback_data limit
    const cbToken = randomHex(6);
    await store.setTelegramCallback(cbToken, {
      slug: btn.slug,
      action: btn.action,
      targetId: btn.targetId,
    });
    const callback_data = `cb:${cbToken}`;
    inlineRow.push({
      text: btn.label,
      callback_data,
    });
    sentButtons.push({ text: btn.label, callback_data, action: btn.action });
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: params.chatId,
      text: params.text,
      ...(inlineRow.length > 0 ? { reply_markup: { inline_keyboard: [inlineRow] } } : {}),
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { description?: string } | null;
    const detail = errBody?.description ? `: ${errBody.description}` : "";
    throw new Error(`Telegram sendMessage failed (${res.status})${detail}`);
  }

  const resBody = (await res.json().catch(() => null)) as {
    result?: { message_id?: number };
  } | null;
  return { messageId: resBody?.result?.message_id, buttons: sentButtons };
}

export async function answerTelegramCallback(callbackQueryId: string, text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export async function editTelegramMessageStatus(params: {
  chatId: number | string;
  messageId: number;
  baseText: string;
  statusLine: string;
  buttons?: { text: string; callback_data: string }[];
}): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;
  const cleanBase = params.baseText.replace(/\nStatus:.*$/s, "").trim();
  const text = `${cleanBase}\nStatus: ${params.statusLine}`;
  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    message_id: params.messageId,
    text,
  };
  if (params.buttons !== undefined) {
    payload.reply_markup = {
      inline_keyboard: params.buttons.length > 0 ? [params.buttons] : [],
    };
  }
  await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export async function sendTelegramReply(params: {
  chatId: number | string;
  replyToMessageId?: number;
  text: string;
}): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: params.chatId,
      text: params.text,
      ...(params.replyToMessageId ? { reply_to_message_id: params.replyToMessageId } : {}),
    }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}
