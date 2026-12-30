import { hmacSha256Hex, timingSafeEqualStr } from "@/lib/security/crypto";

export interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
}

export async function createRazorpayOrder(params: {
  keyId: string;
  keySecret: string;
  amountMinor: number;
  currencyCode: string;
  receiptOrderId: string;
}): Promise<RazorpayOrderResponse> {
  const auth = Buffer.from(`${params.keyId}:${params.keySecret}`, "utf8").toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: params.amountMinor,
      currency: params.currencyCode.toUpperCase(),
      receipt: params.receiptOrderId,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Razorpay order creation failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as RazorpayOrderResponse;
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const expected = hmacSha256Hex(webhookSecret, rawBody);
  return timingSafeEqualStr(signatureHeader.trim().toLowerCase(), expected);
}
