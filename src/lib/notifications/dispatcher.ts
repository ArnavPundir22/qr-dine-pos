import crypto from "node:crypto";
import type { OrderRecord, VenueConfig, WaiterCallRecord } from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import type { TelegramCallbackRecord } from "@/lib/runtime/store";
import { pushToDlq } from "@/lib/sheets/dlq";
import {
  editTelegramMessageStatus,
  sendTelegramAlert,
  type SentTelegramButtonRef,
} from "./telegram";

export interface TelegramButtonSpec {
  label: string;
  slug: string;
  action: TelegramCallbackRecord["action"];
  targetId: string;
}

export type TgMessageKind = "call" | "order_kitchen" | "order_ready" | "order_pay";

export interface TelegramDlqPayload {
  channel: "telegram";
  chatId: string;
  text: string;
  kind?: TgMessageKind;
  targetId?: string;
  buttons?: TelegramButtonSpec[];
}

export interface SentTelegramMessageRef {
  chatId: string;
  messageId: number;
  baseText: string;
  buttons: SentTelegramButtonRef[];
}

function uniqueChatIds(...ids: (string | undefined)[]): string[] {
  return [...new Set(ids.map((id) => (id || "").trim()).filter(Boolean))];
}

/** Kitchen alerts route to Chef group and also copy the Primary Staff group. */
export function getKitchenTelegramChatIds(config: VenueConfig): string[] {
  return uniqueChatIds(config.telegramKitchenChatId, config.telegramChatId);
}

/** Waiter & billing alerts route to Waiter group and also copy the Primary Staff group. */
export function getWaiterTelegramChatIds(config: VenueConfig): string[] {
  return uniqueChatIds(config.telegramWaiterChatId, config.telegramChatId);
}

export function actionToMessageKind(action: TelegramCallbackRecord["action"]): TgMessageKind {
  if (action === "ack" || action === "resolve") return "call";
  if (action === "prep" || action === "ready") return "order_kitchen";
  if (action === "serve") return "order_ready";
  return "order_pay";
}

async function runWithRetry<T>(fn: () => Promise<T>, slug: string, payload: unknown): Promise<T | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === 3) {
        await pushToDlq({
          id: crypto.randomUUID(),
          kind: "notification",
          slug,
          payload,
          attempts: attempt,
          createdAt: new Date().toISOString(),
          lastError: (err as Error)?.message ?? "Notification failed",
        });
        return null;
      }
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
  return null;
}

function dispatchToTargets(
  kind: TgMessageKind,
  chatIds: string[],
  slug: string,
  targetId: string,
  text: string,
  buttons: TelegramButtonSpec[],
): void {
  const storeKey = `tg:msgs:${slug}:${kind}:${targetId}`;
  void Promise.all(
    chatIds.map(async (chatId) => {
      const sent = await runWithRetry(
        () => sendTelegramAlert({ chatId, text, buttons }),
        slug,
        {
          channel: "telegram",
          chatId,
          text,
          kind,
          targetId,
          buttons,
        } satisfies TelegramDlqPayload,
      );
      if (!sent?.messageId) return null;
      return {
        chatId,
        messageId: sent.messageId,
        baseText: text,
        buttons: sent.buttons,
      } satisfies SentTelegramMessageRef;
    }),
  ).then(async (results) => {
    const valid = results.filter((r): r is SentTelegramMessageRef => Boolean(r));
    if (valid.length === 0) return;
    const store = getStore();
    const existing = (await store.getJson<SentTelegramMessageRef[]>(storeKey)) ?? [];
    await store.setJson(storeKey, [...existing, ...valid].slice(-10), 86400);
  });
}

/** Propagates status and remaining action buttons across every Telegram group holding this message. */
export async function syncTelegramMessageStatus(params: {
  slug: string;
  kind: TgMessageKind;
  targetId: string;
  statusLine: string;
  removeAction?: TelegramCallbackRecord["action"];
  clearAllButtons?: boolean;
  excludeChatId?: number | string;
  excludeMessageId?: number;
}): Promise<void> {
  const store = getStore();
  const storeKey = `tg:msgs:${params.slug}:${params.kind}:${params.targetId}`;
  const refs = (await store.getJson<SentTelegramMessageRef[]>(storeKey)) ?? [];
  if (refs.length === 0) return;

  const updatedRefs: SentTelegramMessageRef[] = [];
  await Promise.all(
    refs.map(async (ref) => {
      const nextButtons = params.clearAllButtons
        ? []
        : params.removeAction
          ? ref.buttons.filter((b) => b.action !== params.removeAction)
          : ref.buttons;

      const isExcluded =
        params.excludeChatId !== undefined &&
        params.excludeMessageId !== undefined &&
        ref.chatId === String(params.excludeChatId) &&
        ref.messageId === params.excludeMessageId;

      if (!isExcluded) {
        await editTelegramMessageStatus({
          chatId: ref.chatId,
          messageId: ref.messageId,
          baseText: ref.baseText,
          statusLine: params.statusLine,
          buttons: nextButtons.map((b) => ({ text: b.text, callback_data: b.callback_data })),
        });
      }

      updatedRefs.push({
        ...ref,
        buttons: nextButtons,
      });
    }),
  );

  await store.setJson(storeKey, updatedRefs, 86400);
}

function formatPaymentSummaryTag(order: OrderRecord): string {
  if (order.paymentStatus === "paid") {
    const base = `PAID · ${order.paymentMethod.toUpperCase()}`;
    return order.paymentTxnId ? `${base} (Ref: ${order.paymentTxnId})` : base;
  }
  if (order.paymentTxnId) return `VERIFY UPI · Ref: ${order.paymentTxnId}`;
  if (order.paymentMethod === "upi") return "VERIFY UPI";
  return "UNPAID";
}

export function dispatchOrderAlerts(slug: string, config: VenueConfig, order: OrderRecord): void {
  const targets = getKitchenTelegramChatIds(config);
  if (!config.telegramEnabled || targets.length === 0) return;

  const guestLine = order.customerName
    ? `\nGuest: ${order.customerName}${order.customerPhone ? ` (${order.customerPhone})` : ""}`
    : "";
  const summary = `New Order ${order.orderId}\n${order.tableLabel}${guestLine}\n${order.itemsSummary}\nTotal: ${config.currencySymbol}${order.total.toFixed(2)} (${formatPaymentSummaryTag(order)})`;
  dispatchToTargets("order_kitchen", targets, slug, order.orderId, summary, [
    { label: "Start Preparing", slug, action: "prep", targetId: order.orderId },
    { label: "Mark Ready", slug, action: "ready", targetId: order.orderId },
  ]);
}

export function dispatchOrderReadyAlert(
  slug: string,
  config: VenueConfig,
  order: OrderRecord,
): void {
  const targets = getWaiterTelegramChatIds(config);
  if (!config.telegramEnabled || targets.length === 0) return;

  const summary = `FOOD READY TO SERVE — ${order.orderId}\n${order.tableLabel}\n${order.itemsSummary}\nTotal: ${config.currencySymbol}${order.total.toFixed(2)} (${formatPaymentSummaryTag(order)})\nPlease pick up from kitchen pass and serve now.`;
  dispatchToTargets("order_ready", targets, slug, order.orderId, summary, [
    { label: "Mark Served", slug, action: "serve", targetId: order.orderId },
  ]);
}

export function dispatchPaymentDueAlert(
  slug: string,
  config: VenueConfig,
  order: OrderRecord,
  isReminder = false,
): void {
  const targets = getWaiterTelegramChatIds(config);
  if (!config.telegramEnabled || targets.length === 0) return;

  const headline = isReminder
    ? "UNPAID BILL REMINDER"
    : order.status === "awaiting_payment"
      ? "VERIFY UPI PAYMENT TO START"
      : order.paymentMethod === "upi"
        ? "VERIFY UPI PAYMENT"
        : "PAYMENT PENDING";
  const refLine = order.paymentTxnId ? `\nSubmitted UPI Ref: ${order.paymentTxnId}` : "";
  const guestLine = order.customerName
    ? `\nGuest: ${order.customerName}${order.customerPhone ? ` (${order.customerPhone})` : ""}`
    : "";
  const summary = `${headline} — ${order.orderId}\n${order.tableLabel}${guestLine}\nAmount due: ${config.currencySymbol}${order.total.toFixed(2)}${refLine}\n${order.itemsSummary}\nVerify/collect payment and tap a button below to settle.`;

  const buttons: TelegramButtonSpec[] =
    order.paymentMethod === "upi"
      ? [
          { label: "UPI Verified", slug, action: "pay_upi", targetId: order.orderId },
          { label: "Paid Cash", slug, action: "pay_cash", targetId: order.orderId },
          { label: "Paid Card POS", slug, action: "pay_card", targetId: order.orderId },
        ]
      : [
          { label: "Paid Cash", slug, action: "pay_cash", targetId: order.orderId },
          { label: "Paid Card POS", slug, action: "pay_card", targetId: order.orderId },
          { label: "Paid UPI", slug, action: "pay_upi", targetId: order.orderId },
        ];

  dispatchToTargets("order_pay", targets, slug, order.orderId, summary, buttons);
}

export function dispatchWaiterCallAlerts(
  slug: string,
  config: VenueConfig,
  call: WaiterCallRecord,
): void {
  const targets = getWaiterTelegramChatIds(config);
  if (!config.telegramEnabled || targets.length === 0) return;

  const summary = `Service Request ${call.callId}\n${call.tableLabel}\nType: ${call.requestType.toUpperCase()}${call.note ? `\nNote: ${call.note}` : ""}`;
  dispatchToTargets("call", targets, slug, call.callId, summary, [
    { label: "Acknowledge", slug, action: "ack", targetId: call.callId },
    { label: "Resolve", slug, action: "resolve", targetId: call.callId },
  ]);
}
