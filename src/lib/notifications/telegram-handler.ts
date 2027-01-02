import { canTransitionOrderStatus } from "@/lib/domain/pricing";
import type { PaymentMethod } from "@/lib/domain/schemas";
import {
  actionToMessageKind,
  dispatchOrderAlerts,
  dispatchOrderReadyAlert,
  dispatchPaymentDueAlert,
  syncTelegramMessageStatus,
  type SentTelegramMessageRef,
} from "@/lib/notifications/dispatcher";
import { getStore } from "@/lib/runtime";
import { getSSEHub } from "@/lib/runtime/sse-hub";
import { readObservedTelegramChats, writeObservedTelegramChats } from "@/lib/sheets/local-store";
import { listTenants, resolveTenant } from "@/lib/sheets/tenant-resolver";
import {
  getVenueSnapshot,
  updateOrderRecord,
  updateWaiterCallRecord,
} from "@/lib/sheets/venue-service";
import {
  answerTelegramCallback,
  editTelegramMessageStatus,
  sendTelegramReply,
} from "./telegram";

export interface TelegramInlineButton {
  text?: string;
  callback_data?: string;
}

export interface TelegramChatRef {
  id: number | string;
  title?: string;
  type?: string;
}

export interface TelegramMessagePayload {
  message_id: number;
  from?: { first_name?: string; username?: string; is_bot?: boolean };
  chat?: TelegramChatRef;
  text?: string;
  reply_to_message?: {
    message_id?: number;
    text?: string;
    chat?: TelegramChatRef;
    reply_markup?: {
      inline_keyboard?: TelegramInlineButton[][];
    };
  };
  reply_markup?: {
    inline_keyboard?: TelegramInlineButton[][];
  };
}

export interface TelegramUpdate {
  update_id?: number;
  callback_query?: {
    id: string;
    from?: { first_name?: string; username?: string };
    data?: string;
    message?: TelegramMessagePayload;
  };
  message?: TelegramMessagePayload;
  my_chat_member?: {
    chat?: TelegramChatRef;
  };
}

export interface DiscoveredTelegramChat {
  chatId: string;
  title: string;
  type: string;
  lastSeenAt: string;
}

type TgAction = "ack" | "prep" | "ready" | "resolve" | "serve" | "pay_cash" | "pay_card" | "pay_upi";

const RECENT_CHATS_KEY = "tg:recent_chats";

async function recordObservedChat(chat?: TelegramChatRef): Promise<void> {
  if (!chat || chat.id === undefined) return;
  const chatId = String(chat.id).trim();
  // Only track negative group/supergroup chat IDs
  if (!chatId.startsWith("-")) return;

  const store = getStore();
  await store.withLock(RECENT_CHATS_KEY, 3000, async () => {
    const inStore = (await store.getJson<DiscoveredTelegramChat[]>(RECENT_CHATS_KEY)) ?? [];
    const onDisk = readObservedTelegramChats<DiscoveredTelegramChat>();
    const existing = inStore.length > 0 ? inStore : onDisk;
    const next: DiscoveredTelegramChat[] = [
      {
        chatId,
        title: chat.title || `Group ${chatId}`,
        type: chat.type || "group",
        lastSeenAt: new Date().toISOString(),
      },
      ...existing.filter((c) => c.chatId !== chatId),
    ].slice(0, 12);
    await store.setJson(RECENT_CHATS_KEY, next, 86400 * 7);
    writeObservedTelegramChats(next);
  });
}

function inferActionFromButtonLabel(label: string): TgAction | null {
  const norm = label.trim().toLowerCase();
  if (norm.includes("ack")) return "ack";
  if (norm.includes("resolve")) return "resolve";
  if (norm.includes("prep")) return "prep";
  if (norm.includes("ready")) return "ready";
  if (norm.includes("serve")) return "serve";
  if (norm.includes("cash")) return "pay_cash";
  if (norm.includes("card")) return "pay_card";
  if (norm.includes("upi")) return "pay_upi";
  return null;
}

function parseReplyCommand(text: string, isCall: boolean): TgAction | null {
  const cleaned = text
    .replace(/@[A-Za-z0-9_]+/g, "")
    .replace(/^\//, "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;

  if (isCall) {
    if (/(^|\b)(ack|acknowledged|claim|claimed|coming|ok)(\b|$)/.test(cleaned)) return "ack";
    if (/(^|\b)(resolve|resolved|done|closed|complete|completed|served)(\b|$)/.test(cleaned)) {
      return "resolve";
    }
    return null;
  }

  if (/(^|\b)(cash|paid_cash|paid cash)(\b|$)/.test(cleaned)) return "pay_cash";
  if (/(^|\b)(card|card_pos|paid card)(\b|$)/.test(cleaned)) return "pay_card";
  if (/(^|\b)(upi|paid upi)(\b|$)/.test(cleaned)) return "pay_upi";
  if (/(^|\b)paid(\b|$)/.test(cleaned)) return "pay_cash";
  if (/(^|\b)(prep|preparing|start|cooking|started)(\b|$)/.test(cleaned)) return "prep";
  if (/(^|\b)(ready|prepared|pickup)(\b|$)/.test(cleaned)) return "ready";
  if (/(^|\b)(serve|served|delivered|done)(\b|$)/.test(cleaned)) return "serve";
  return null;
}

async function resolveSlugByChatId(chatId: number | string): Promise<string | null> {
  const target = String(chatId).trim();
  if (!target) return null;
  const tenants = await listTenants();
  for (const t of tenants) {
    if (t.status !== "active") continue;
    const snap = await getVenueSnapshot(t.slug).catch(() => null);
    if (!snap?.config.telegramEnabled) continue;
    const allowed = [
      snap.config.telegramChatId,
      snap.config.telegramKitchenChatId,
      snap.config.telegramWaiterChatId,
    ]
      .map((id) => (id || "").trim())
      .filter(Boolean);
    if (allowed.includes(target)) {
      return t.slug;
    }
  }
  return null;
}

async function executeTelegramAction(params: {
  slug: string;
  action: TgAction;
  targetId: string;
  actor: string;
}): Promise<{
  ok: boolean;
  notice: string;
  statusLine?: string;
  remainingButtons?: { text: string; callback_data: string }[];
}> {
  const tenant = await resolveTenant(params.slug);
  if (!tenant) return { ok: false, notice: "Venue not found." };

  const hub = getSSEHub();

  if (params.action === "ack") {
    let alreadyClaimedBy = "";
    const updatedCall = await updateWaiterCallRecord(tenant, params.targetId, (cur) => {
      if (cur.status !== "open" && cur.handledBy) {
        alreadyClaimedBy = cur.handledBy;
        return cur;
      }
      return {
        ...cur,
        status: "acknowledged",
        handledBy: params.actor,
      };
    });
    if (!updatedCall) return { ok: false, notice: "Request not found." };
    await hub.publish(`staff:${tenant.slug}`, "call.updated", updatedCall);
    const notice = alreadyClaimedBy
      ? `Already claimed by ${alreadyClaimedBy}`
      : `Claimed by ${params.actor}`;
    return {
      ok: true,
      notice,
      statusLine: `${updatedCall.status.toUpperCase()} (${updatedCall.handledBy || params.actor})`,
    };
  }

  if (params.action === "resolve") {
    const updatedCall = await updateWaiterCallRecord(tenant, params.targetId, (cur) => {
      if (cur.status === "resolved") return cur;
      return {
        ...cur,
        status: "resolved",
        handledBy: cur.handledBy || params.actor,
        resolvedAt: new Date().toISOString(),
      };
    });
    if (!updatedCall) return { ok: false, notice: "Request not found." };
    await hub.publish(`staff:${tenant.slug}`, "call.updated", updatedCall);
    return {
      ok: true,
      notice: `Resolved by ${params.actor}`,
      statusLine: `RESOLVED (${updatedCall.handledBy || params.actor})`,
      remainingButtons: [],
    };
  }

  if (params.action === "pay_cash" || params.action === "pay_card" || params.action === "pay_upi") {
    const method: PaymentMethod =
      params.action === "pay_card" ? "card_pos" : params.action === "pay_upi" ? "upi" : "cash";
    let alreadyPaid = false;
    let isCancelled = false;
    let promotedFromAwaiting = false;
    const updatedOrder = await updateOrderRecord(tenant, params.targetId, (cur) => {
      if (cur.status === "cancelled") {
        isCancelled = true;
        return cur;
      }
      if (cur.paymentStatus === "paid") {
        alreadyPaid = true;
        return cur;
      }
      if (cur.status === "awaiting_payment") promotedFromAwaiting = true;
      return {
        ...cur,
        status: cur.status === "awaiting_payment" ? "pending" : cur.status,
        paymentStatus: "paid",
        paymentMethod: method,
        updatedAt: new Date().toISOString(),
      };
    });
    if (!updatedOrder) return { ok: false, notice: "Order not found." };
    if (isCancelled) {
      return {
        ok: false,
        notice: `Order ${updatedOrder.orderId} was cancelled and cannot be marked paid.`,
        statusLine: "CANCELLED",
        remainingButtons: [],
      };
    }
    await hub.publish(`staff:${tenant.slug}`, promotedFromAwaiting ? "order.created" : "order.updated", updatedOrder);
    await hub.publish(`order:${tenant.slug}:${updatedOrder.orderId}`, "order.paid", {
      orderId: updatedOrder.orderId,
      status: updatedOrder.status,
      paymentStatus: updatedOrder.paymentStatus,
      updatedAt: updatedOrder.updatedAt,
    });
    if (promotedFromAwaiting && updatedOrder.status === "pending") {
      const snapshot = await getVenueSnapshot(tenant.slug);
      if (snapshot) dispatchOrderAlerts(tenant.slug, snapshot.config, updatedOrder);
    }

    return {
      ok: true,
      notice: alreadyPaid
        ? `Order ${updatedOrder.orderId} is already paid.`
        : `Payment marked PAID (${method.toUpperCase()}) by ${params.actor}`,
      statusLine: `PAID · ${method.toUpperCase()} (settled by ${params.actor})`,
      remainingButtons: [],
    };
  }

  const nextStatus =
    params.action === "prep" ? "preparing" : params.action === "serve" ? "served" : "ready";
  let invalidTransitionFrom = "";
  let prevStatus = "";
  const updatedOrder = await updateOrderRecord(tenant, params.targetId, (cur) => {
    prevStatus = cur.status;
    if (!canTransitionOrderStatus(cur.status, nextStatus)) {
      invalidTransitionFrom = cur.status;
      return cur;
    }
    return { ...cur, status: nextStatus, updatedAt: new Date().toISOString() };
  });
  if (!updatedOrder) return { ok: false, notice: "Order not found." };

  if (invalidTransitionFrom) {
    return {
      ok: false,
      notice: `Order ${updatedOrder.orderId} is already ${invalidTransitionFrom}.`,
    };
  }

  await hub.publish(`staff:${tenant.slug}`, "order.updated", updatedOrder);
  await hub.publish(`order:${tenant.slug}:${updatedOrder.orderId}`, "order.updated", {
    orderId: updatedOrder.orderId,
    status: updatedOrder.status,
    paymentStatus: updatedOrder.paymentStatus,
    updatedAt: updatedOrder.updatedAt,
  });

  if (prevStatus !== updatedOrder.status) {
    const snapshot = await getVenueSnapshot(tenant.slug);
    if (snapshot) {
      if (updatedOrder.status === "ready") {
        dispatchOrderReadyAlert(tenant.slug, snapshot.config, updatedOrder);
      } else if (updatedOrder.status === "served" && updatedOrder.paymentStatus === "unpaid") {
        dispatchPaymentDueAlert(tenant.slug, snapshot.config, updatedOrder, false);
      }
    }
  }

  return {
    ok: true,
    notice: `Order ${updatedOrder.orderId} -> ${updatedOrder.status}`,
    statusLine: `${updatedOrder.status.toUpperCase()} (updated by ${params.actor})`,
    remainingButtons: updatedOrder.status === "ready" || updatedOrder.status === "served" ? [] : undefined,
  };
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<{
  handled: boolean;
  expired?: boolean;
  notice?: string;
}> {
  await recordObservedChat(
    update.callback_query?.message?.chat ?? update.message?.chat ?? update.my_chat_member?.chat,
  );

  if (update.callback_query?.data?.startsWith("cb:")) {
    const cq = update.callback_query;
    const cbToken = cq.data!.slice(3);
    const actor = cq.from?.first_name || cq.from?.username || "Telegram Staff";

    let resolved: { slug: string; action: TgAction; targetId: string } | null =
      (await getStore().getTelegramCallback(cbToken)) ?? null;

    if (!resolved && cq.message?.text && cq.message.chat?.id !== undefined) {
      const slug = await resolveSlugByChatId(cq.message.chat.id);
      const idMatch = cq.message.text.match(/\b((?:CALL|ORD)-\d{8}-[A-Z0-9]+)\b/);
      let matchedAction: TgAction | null = null;
      for (const row of cq.message.reply_markup?.inline_keyboard ?? []) {
        for (const btn of row) {
          if (btn.callback_data === cq.data && btn.text) {
            matchedAction = inferActionFromButtonLabel(btn.text);
          }
        }
      }
      if (slug && idMatch && matchedAction) {
        resolved = { slug, action: matchedAction, targetId: idMatch[1]! };
      }
    }

    if (!resolved) {
      await answerTelegramCallback(cq.id, "Action link expired.");
      return { handled: true, expired: true };
    }

    const res = await executeTelegramAction({ ...resolved, actor });
    await answerTelegramCallback(cq.id, res.notice);

    if (res.ok && res.statusLine && cq.message?.chat?.id !== undefined && cq.message.message_id) {
      const keepButtons =
        res.remainingButtons !== undefined
          ? res.remainingButtons
          : cq.message.reply_markup?.inline_keyboard?.[0]
              ?.filter((b): b is { text: string; callback_data: string } =>
                Boolean(b.text && b.callback_data && b.callback_data !== cq.data),
              );
      await editTelegramMessageStatus({
        chatId: cq.message.chat.id,
        messageId: cq.message.message_id,
        baseText: cq.message.text || resolved.targetId,
        statusLine: res.statusLine,
        buttons: keepButtons,
      });
      await syncTelegramMessageStatus({
        slug: resolved.slug,
        kind: actionToMessageKind(resolved.action),
        targetId: resolved.targetId,
        statusLine: res.statusLine,
        removeAction: resolved.action,
        clearAllButtons: res.remainingButtons !== undefined && res.remainingButtons.length === 0,
        excludeChatId: cq.message.chat.id,
        excludeMessageId: cq.message.message_id,
      });
    } else if (res.ok && res.statusLine) {
      await syncTelegramMessageStatus({
        slug: resolved.slug,
        kind: actionToMessageKind(resolved.action),
        targetId: resolved.targetId,
        statusLine: res.statusLine,
        removeAction: resolved.action,
        clearAllButtons: res.remainingButtons !== undefined && res.remainingButtons.length === 0,
      });
    }

    return { handled: true, notice: res.notice };
  }

  // Handle reply-to-message commands (/resolved, /ready, /served, /cash, /card, /upi, or plain text with privacy disabled)
  const msg = update.message;
  if (
    msg?.text &&
    msg.chat?.id !== undefined &&
    !msg.from?.is_bot &&
    String(msg.chat.id).trim().startsWith("-") &&
    !msg.reply_to_message?.text &&
    /^\/(ping|id)\b/i.test(msg.text.replace(/@[A-Za-z0-9_]+/g, "").trim())
  ) {
    const groupTitle = msg.chat.title || `Group ${msg.chat.id}`;
    await sendTelegramReply({
      chatId: msg.chat.id,
      replyToMessageId: msg.message_id,
      text: `Group detected: ${groupTitle}\nChat ID: ${msg.chat.id}\nOpen Admin Studio -> Settings & Ops -> Detect Groups to assign Primary, Kitchen, or Waiter.`,
    });
    return { handled: true, notice: `Detected ${groupTitle} (${msg.chat.id})` };
  }

  if (msg?.text && msg.chat?.id !== undefined && !msg.from?.is_bot && msg.reply_to_message?.text) {
    const slug = await resolveSlugByChatId(msg.chat.id);
    if (!slug) return { handled: false };

    const idMatch = msg.reply_to_message.text.match(/\b((?:CALL|ORD)-\d{8}-[A-Z0-9]+)\b/);
    if (!idMatch) return { handled: false };

    const targetId = idMatch[1]!;
    const action = parseReplyCommand(msg.text, targetId.startsWith("CALL-"));
    if (!action) return { handled: false };

    const actor = msg.from?.first_name || msg.from?.username || "Telegram Staff";
    const res = await executeTelegramAction({ slug, action, targetId, actor });
    await sendTelegramReply({
      chatId: msg.chat.id,
      replyToMessageId: msg.message_id,
      text: res.notice,
    });
    if (res.ok && res.statusLine && msg.reply_to_message.message_id) {
      const msgKind = actionToMessageKind(action);
      let replyKeepButtons = res.remainingButtons;
      if (replyKeepButtons === undefined) {
        const markupBtns = msg.reply_to_message.reply_markup?.inline_keyboard?.[0]?.filter(
          (b): b is { text: string; callback_data: string } =>
            Boolean(b.text && b.callback_data && inferActionFromButtonLabel(b.text) !== action),
        );
        if (markupBtns) {
          replyKeepButtons = markupBtns;
        } else {
          const trackedRefs = await getStore().getJson<SentTelegramMessageRef[]>(
            `tg:msgs:${slug}:${msgKind}:${targetId}`,
          );
          const tracked = trackedRefs?.find(
            (r) =>
              r.chatId === String(msg.chat!.id) &&
              r.messageId === msg.reply_to_message!.message_id,
          );
          if (tracked) {
            replyKeepButtons = tracked.buttons
              .filter((b) => b.action !== action)
              .map((b) => ({ text: b.text, callback_data: b.callback_data }));
          }
        }
      }

      await editTelegramMessageStatus({
        chatId: msg.chat.id,
        messageId: msg.reply_to_message.message_id,
        baseText: msg.reply_to_message.text,
        statusLine: res.statusLine,
        buttons: replyKeepButtons,
      });
      await syncTelegramMessageStatus({
        slug,
        kind: msgKind,
        targetId,
        statusLine: res.statusLine,
        removeAction: action,
        clearAllButtons: res.remainingButtons !== undefined && res.remainingButtons.length === 0,
        excludeChatId: msg.chat.id,
        excludeMessageId: msg.reply_to_message.message_id,
      });
    }
    return { handled: true, notice: res.notice };
  }

  return { handled: false };
}
