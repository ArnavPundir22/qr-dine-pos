import { hmacSha256Hex, timingSafeEqualStr } from "@/lib/security/crypto";

export interface StripeIntentResponse {
  id: string;
  client_secret: string;
}

export async function createStripePaymentIntent(params: {
  secretKey: string;
  amountMinor: number;
  currencyCode: string;
  orderId: string;
  slug: string;
}): Promise<StripeIntentResponse> {
  const form = new URLSearchParams();
  form.set("amount", String(params.amountMinor));
  form.set("currency", params.currencyCode.toLowerCase());
  form.set("metadata[orderId]", params.orderId);
  form.set("metadata[slug]", params.slug);
  form.set("automatic_payment_methods[enabled]", "true");

  const res = await fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Stripe PaymentIntent failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as StripeIntentResponse;
}

export interface StripeCheckoutResponse {
  id: string;
  url: string;
  payment_intent: string | null;
}

export async function createStripeCheckoutSession(params: {
  secretKey: string;
  amountMinor: number;
  currencyCode: string;
  orderId: string;
  slug: string;
  restaurantName: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<StripeCheckoutResponse> {
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("success_url", params.successUrl);
  form.set("cancel_url", params.cancelUrl);
  form.set("line_items[0][price_data][currency]", params.currencyCode.toLowerCase());
  form.set("line_items[0][price_data][unit_amount]", String(params.amountMinor));
  form.set("line_items[0][price_data][product_data][name]", `${params.restaurantName} · ${params.orderId}`);
  form.set("line_items[0][quantity]", "1");
  form.set("payment_intent_data[metadata][orderId]", params.orderId);
  form.set("payment_intent_data[metadata][slug]", params.slug);
  form.set("metadata[orderId]", params.orderId);
  form.set("metadata[slug]", params.slug);

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Stripe Checkout failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as StripeCheckoutResponse;
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string,
  toleranceSec = 300,
): boolean {
  if (!sigHeader || !webhookSecret) return false;
  const parts = sigHeader.split(",").map((p) => p.trim());
  let timestamp = "";
  const v1Sigs: string[] = [];

  for (const part of parts) {
    if (part.startsWith("t=")) timestamp = part.slice(2);
    if (part.startsWith("v1=")) v1Sigs.push(part.slice(3));
  }

  if (!timestamp || v1Sigs.length === 0) return false;
  const tsNum = Number(timestamp);
  if (Number.isNaN(tsNum)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > toleranceSec) return false;

  const expected = hmacSha256Hex(webhookSecret, `${timestamp}.${rawBody}`);
  return v1Sigs.some((sig) => timingSafeEqualStr(sig.toLowerCase(), expected));
}
