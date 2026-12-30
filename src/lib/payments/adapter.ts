import { toMinor } from "@/lib/domain/pricing";
import type { OrderRecord, VenueConfig } from "@/lib/domain/schemas";
import { decryptSecret } from "@/lib/security/crypto";
import { createRazorpayOrder } from "./razorpay";
import { createStripeCheckoutSession, createStripePaymentIntent } from "./stripe";

export interface CreatedPaymentIntent {
  provider: "razorpay" | "stripe" | "upi_static";
  intentId: string;
  amount: number;
  amountMinor: number;
  currencyCode: string;
  publicKeyId?: string;
  clientSecret?: string;
  checkoutUrl?: string;
  upiUri?: string;
  upiVpa?: string;
}

export async function createUnifiedPaymentIntent(params: {
  slug: string;
  order: OrderRecord;
  config: VenueConfig;
  provider: "razorpay" | "stripe" | "upi_static";
  returnUrl?: string;
}): Promise<CreatedPaymentIntent> {
  const amountMinor = toMinor(params.order.total);

  if (params.provider === "upi_static") {
    const vpa = params.config.upiVpa || "merchant@upi";
    const pn = encodeURIComponent(params.config.restaurantName);
    const tn = encodeURIComponent(`Order ${params.order.orderId}`);
    const am = params.order.total.toFixed(2);
    const upiUri = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${pn}&am=${am}&cu=${params.config.currencyCode}&tr=${encodeURIComponent(params.order.orderId)}&tn=${tn}`;
    return {
      provider: "upi_static",
      intentId: `upi_${params.order.orderId}`,
      amount: params.order.total,
      amountMinor,
      currencyCode: params.config.currencyCode,
      upiUri,
      upiVpa: vpa,
    };
  }

  const secret = decryptSecret(params.config.paymentSecretEnc);
  if (!secret) {
    throw new Error(`Payment provider "${params.provider}" secret is not configured`);
  }

  if (params.provider === "razorpay") {
    if (!params.config.paymentKeyId) throw new Error("Razorpay key ID is missing");
    const rzp = await createRazorpayOrder({
      keyId: params.config.paymentKeyId,
      keySecret: secret,
      amountMinor,
      currencyCode: params.config.currencyCode,
      receiptOrderId: params.order.orderId,
    });
    return {
      provider: "razorpay",
      intentId: rzp.id,
      amount: params.order.total,
      amountMinor,
      currencyCode: params.config.currencyCode,
      publicKeyId: params.config.paymentKeyId,
    };
  }

  if (params.returnUrl) {
    const session = await createStripeCheckoutSession({
      secretKey: secret,
      amountMinor,
      currencyCode: params.config.currencyCode,
      orderId: params.order.orderId,
      slug: params.slug,
      restaurantName: params.config.restaurantName,
      successUrl: params.returnUrl,
      cancelUrl: params.returnUrl,
    });
    return {
      provider: "stripe",
      intentId: session.payment_intent || session.id,
      amount: params.order.total,
      amountMinor,
      currencyCode: params.config.currencyCode,
      publicKeyId: params.config.paymentKeyId,
      checkoutUrl: session.url,
    };
  }

  const stripe = await createStripePaymentIntent({
    secretKey: secret,
    amountMinor,
    currencyCode: params.config.currencyCode,
    orderId: params.order.orderId,
    slug: params.slug,
  });
  return {
    provider: "stripe",
    intentId: stripe.id,
    amount: params.order.total,
    amountMinor,
    currencyCode: params.config.currencyCode,
    publicKeyId: params.config.paymentKeyId,
    clientSecret: stripe.client_secret,
  };
}
