import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it } from "vitest";
import { GET as getHealth } from "@/app/api/health/route";
import { GET as getReady } from "@/app/api/ready/route";
import { GET as getSetup, POST as postSetup } from "@/app/api/setup/route";
import { GET as getUploadFile } from "@/app/api/uploads/[slug]/[filename]/route";
import { GET as getBootstrap } from "@/app/api/r/[slug]/bootstrap/route";
import { POST as postValidateCoupon } from "@/app/api/r/[slug]/coupons/validate/route";
import { POST as postOrder } from "@/app/api/r/[slug]/orders/route";
import { GET as getOrder } from "@/app/api/r/[slug]/orders/[orderId]/route";
import { GET as getTableOrders } from "@/app/api/r/[slug]/table-orders/route";
import { POST as postPaymentIntent } from "@/app/api/r/[slug]/payments/create-intent/route";
import { POST as postWaiterCall } from "@/app/api/r/[slug]/waiter-calls/route";
import { POST as postFeedback } from "@/app/api/r/[slug]/feedback/route";
import { POST as postAuthLogin } from "@/app/api/r/[slug]/auth/login/route";
import { POST as postAuthRefresh } from "@/app/api/r/[slug]/auth/refresh/route";
import { PUT as putAdminCoupons } from "@/app/api/r/[slug]/admin/coupons/route";
import { PUT as putAdminMenu } from "@/app/api/r/[slug]/admin/menu/route";
import { PUT as putAdminSettings } from "@/app/api/r/[slug]/admin/settings/route";
import { GET as getAdminTelegramChats } from "@/app/api/r/[slug]/admin/telegram/chats/route";
import { POST as postAdminTelegramTest } from "@/app/api/r/[slug]/admin/telegram/test/route";
import { POST as postAdminUpload } from "@/app/api/r/[slug]/admin/upload/route";
import { POST as postRotatePrintToken } from "@/app/api/r/[slug]/admin/print-token/rotate/route";
import { POST as postRotateTableQr } from "@/app/api/r/[slug]/admin/tables/[tableId]/rotate-qr/route";
import { POST as postStaffManualOrder } from "@/app/api/r/[slug]/staff/orders/route";
import { GET as getOrderKot } from "@/app/api/r/[slug]/staff/orders/[orderId]/kot/route";
import { POST as postKotAck } from "@/app/api/r/[slug]/staff/orders/[orderId]/kot-ack/route";
import { PATCH as patchStaffOrder } from "@/app/api/r/[slug]/staff/orders/[orderId]/route";
import { GET as getStaffSnapshotRoute } from "@/app/api/r/[slug]/staff/snapshot/route";
import { POST as postPaymentWebhook } from "@/app/api/webhooks/payments/[provider]/[slug]/route";
import { POST as postTelegramWebhook } from "@/app/api/webhooks/telegram/route";
import { POST as postVendorLogin } from "@/app/api/vendor/auth/login/route";
import { POST as postVendorCreateSheet } from "@/app/api/vendor/create-sheet/route";
import { GET as getVendorSheetKit } from "@/app/api/vendor/sheet-kit/route";
import { POST as postVendorResetLink } from "@/app/api/vendor/reset-link/route";
import { POST as postResetPin } from "@/app/api/r/[slug]/auth/reset-pin/route";
import { DEMO_SLUG, createDemoConfig } from "@/lib/demo/seed";
import { getStore } from "@/lib/runtime";
import { signTableQr } from "@/lib/security/qr-hmac";
import {
  getActiveOrdersAndCalls,
  getVenueSnapshot,
  saveVenueTabUpdate,
} from "@/lib/sheets/venue-service";

function makeReq(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new NextRequest(new URL(url, "http://localhost:3000"), init);
}

describe("End-to-End API Route Integration (Demo Mode)", () => {
  const cfg = createDemoConfig();
  const sig = signTableQr(cfg.qrSecret, DEMO_SLUG, "T01", 1);

  it("serves /api/health and /api/ready as 200", async () => {
    const h = await getHealth();
    expect(h.status).toBe(200);
    const r = await getReady();
    expect(r.status).toBe(200);
  });

  it("bootstraps valid signed QR and rejects invalid QR sig with 403", async () => {
    const okRes = await getBootstrap(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/bootstrap?tableId=T01&sig=${sig}`),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { menu: unknown[] };
    expect(body.menu.length).toBeGreaterThan(5);

    const badRes = await getBootstrap(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/bootstrap?tableId=T01&sig=badsignature000000`),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(badRes.status).toBe(403);
  });

  it("creates order idempotently, blocks duplicate feedback, and enforces waiter cooldown", async () => {
    const missingGuestRes = await postOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "missing-guest-1" },
        body: JSON.stringify({
          tableId: "T01",
          sig,
          paymentPreference: "counter",
          items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: 95, note: "" }],
        }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(missingGuestRes.status).toBe(400);

    const idem = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const payload = JSON.stringify({
      tableId: "T01",
      sig,
      customerName: "Karan",
      customerPhone: "9811022109",
      paymentPreference: "counter",
      items: [{ itemId: "ITM-301", qty: 2, selectedModifierIds: [], clientUnitPrice: 95, note: "" }],
    });

    const r1 = await postOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
        body: payload,
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(r1.status).toBe(201);
    const d1 = (await r1.json()) as { orderId: string; trackerToken: string; total: number };
    expect(d1.total).toBe(199.5); // 190 + 5% tax

    const r2 = await postOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
        body: payload,
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(r2.status).toBe(201);
    const d2 = (await r2.json()) as { orderId: string };
    expect(d2.orderId).toBe(d1.orderId);

    // Feedback once succeeds, twice returns 409
    const fb1 = await postFeedback(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: d1.orderId, trackerToken: d1.trackerToken, rating: 5 }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(fb1.status).toBe(201);

    const fb2 = await postFeedback(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: d1.orderId, trackerToken: d1.trackerToken, rating: 4 }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(fb2.status).toBe(409);

    // Waiter call succeeds first time, then 429 cooldown on repeat
    const wc1 = await postWaiterCall(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/waiter-calls`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "11111111-2222-4333-8444-555555555555",
        },
        body: JSON.stringify({ tableId: "T01", sig, requestType: "water" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(wc1.status).toBe(201);

    const wc2 = await postWaiterCall(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/waiter-calls`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "66666666-7777-4888-8999-000000000000",
        },
        body: JSON.stringify({ tableId: "T01", sig, requestType: "water" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(wc2.status).toBe(429);
  });

  it("rotates staff refresh tokens and detects reuse", async () => {
    const loginRes = await postAuthLogin(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "staff", pin: "1111" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(loginRes.status).toBe(200);
    const refreshCookie = loginRes.cookies.get("qr_refresh")?.value;
    expect(refreshCookie).toBeTruthy();

    const ref1 = await postAuthRefresh(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/refresh`, {
        method: "POST",
        headers: { cookie: `qr_refresh=${refreshCookie}` },
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(ref1.status).toBe(200);

    // Reusing old refresh token fails with 401 TOKEN_REVOKED
    const refReplay = await postAuthRefresh(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/refresh`, {
        method: "POST",
        headers: { cookie: `qr_refresh=${refreshCookie}` },
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(refReplay.status).toBe(401);
  });

  it("issues single-use reset link from vendor session and consumes it once", async () => {
    process.env.VENDOR_ADMIN_SECRET = "dev-vendor-secret-change-me";
    const vLogin = await postVendorLogin(
      makeReq("http://localhost:3000/api/vendor/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: "dev-vendor-secret-change-me" }),
      }),
    );
    expect(vLogin.status).toBe(200);
    const vCookie = vLogin.cookies.get("qr_vendor_session")?.value;
    const csrfCookie = vLogin.cookies.get("qr_csrf")?.value;

    const linkRes = await postVendorResetLink(
      makeReq("http://localhost:3000/api/vendor/reset-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_vendor_session=${vCookie}; qr_csrf=${csrfCookie}`,
          "x-csrf-token": csrfCookie!,
        },
        body: JSON.stringify({ slug: DEMO_SLUG, role: "staff" }),
      }),
    );
    expect(linkRes.status).toBe(200);
    const { resetUrl } = (await linkRes.json()) as { resetUrl: string };
    const token = new URL(resetUrl).searchParams.get("token")!;

    const resetWrongSlug = await postResetPin(
      makeReq("http://localhost:3000/api/r/nonexistent-cafe/auth/reset-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPin: "4444" }),
      }),
      { params: Promise.resolve({ slug: "nonexistent-cafe" }) },
    );
    expect(resetWrongSlug.status).toBe(404);

    // Token must NOT be burned by wrong slug attempt above
    const rst1 = await postResetPin(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/reset-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPin: "5555" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(rst1.status).toBe(200);

    const rst2 = await postResetPin(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/reset-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPin: "6666" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(rst2.status).toBe(410);
  });

  it("handles encrypted payment secret, awaiting_payment webhook promotion, print token KOT, and table QR rotation", async () => {
    const adminLogin = await postAuthLogin(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "admin", pin: "9999" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(adminLogin.status).toBe(200);
    const access = adminLogin.cookies.get("qr_access")?.value ?? "";
    const csrf = adminLogin.cookies.get("qr_csrf")?.value ?? "";
    expect(access).toBeTruthy();
    expect(csrf).toBeTruthy();
    const adminHeaders = {
      "Content-Type": "application/json",
      cookie: `qr_access=${access}; qr_csrf=${csrf}`,
      "x-csrf-token": csrf,
    };

    // Enable payBeforeKitchen + UPI intent + encrypted webhook secret
    const setRes = await putAdminSettings(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/admin/settings`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          payBeforeKitchen: true,
          paymentProvider: "upi_static",
          paymentSecretPlain: "whsec_rzp_demo_secret",
        }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(setRes.status).toBe(200);

    // Create online order -> held as awaiting_payment
    const onlineOrderRes = await postOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "99999999-1111-4111-8111-111111111111",
        },
        body: JSON.stringify({
          tableId: "T01",
          sig,
          customerName: "Rohan",
          customerPhone: "9876543210",
          paymentPreference: "online",
          items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: 95 }],
        }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(onlineOrderRes.status).toBe(201);
    const ord = (await onlineOrderRes.json()) as {
      orderId: string;
      status: string;
      trackerToken: string;
    };
    expect(ord.status).toBe("awaiting_payment");

    // Create payment intent so intentId -> { slug, orderId } is indexed
    const piRes = await postPaymentIntent(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/payments/create-intent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "88888888-1111-4111-8111-111111111111",
        },
        body: JSON.stringify({
          orderId: ord.orderId,
          trackerToken: ord.trackerToken,
          provider: "upi_static",
        }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(piRes.status).toBe(200);
    const { intentId } = (await piRes.json()) as { intentId: string };

    // Fire signed Razorpay webhook for that intent -> promotes awaiting_payment -> pending & paid
    const whBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_demo_991", order_id: intentId } } },
    });
    const whSig = crypto
      .createHmac("sha256", "whsec_rzp_demo_secret")
      .update(whBody)
      .digest("hex");

    const badWh = await postPaymentWebhook(
      makeReq(`http://localhost:3000/api/webhooks/payments/razorpay/${DEMO_SLUG}`, {
        method: "POST",
        headers: { "x-razorpay-signature": "bad" },
        body: whBody,
      }),
      { params: Promise.resolve({ provider: "razorpay", slug: DEMO_SLUG }) },
    );
    expect(badWh.status).toBe(401);

    const okWh = await postPaymentWebhook(
      makeReq(`http://localhost:3000/api/webhooks/payments/razorpay/${DEMO_SLUG}`, {
        method: "POST",
        headers: { "x-razorpay-signature": whSig },
        body: whBody,
      }),
      { params: Promise.resolve({ provider: "razorpay", slug: DEMO_SLUG }) },
    );
    expect(okWh.status).toBe(200);

    // Duplicate webhook is cleanly deduplicated
    const dupWh = await postPaymentWebhook(
      makeReq(`http://localhost:3000/api/webhooks/payments/razorpay/${DEMO_SLUG}`, {
        method: "POST",
        headers: { "x-razorpay-signature": whSig },
        body: whBody,
      }),
      { params: Promise.resolve({ provider: "razorpay", slug: DEMO_SLUG }) },
    );
    expect(await dupWh.json()).toMatchObject({ ok: true, deduplicated: true });

    const tracked = await getOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders/${ord.orderId}?token=${ord.trackerToken}`),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(await tracked.json()).toMatchObject({ status: "pending", paymentStatus: "paid" });

    // Scoped print-agent token auth on KOT & kot-ack
    const rotTok = await postRotatePrintToken(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/admin/print-token/rotate`, {
        method: "POST",
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    const { printAgentToken } = (await rotTok.json()) as { printAgentToken: string };
    expect(printAgentToken.startsWith("pat_")).toBe(true);

    const kotRes = await getOrderKot(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${ord.orderId}/kot`, {
        headers: { Authorization: `Bearer ${printAgentToken}` },
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(kotRes.status).toBe(200);
    const kotJson = (await kotRes.json()) as { escPosBase64: string };
    expect(Buffer.from(kotJson.escPosBase64, "base64").toString("utf8")).toContain(ord.orderId);

    const ackRes = await postKotAck(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${ord.orderId}/kot-ack`, {
        method: "POST",
        headers: { Authorization: `Bearer ${printAgentToken}` },
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(ackRes.status).toBe(200);

    // Table QR rotation invalidates v1 signature on T02
    const t02v1Sig = signTableQr(cfg.qrSecret, DEMO_SLUG, "T02", 1);
    await postRotateTableQr(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/admin/tables/T02/rotate-qr`, {
        method: "POST",
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG, tableId: "T02" }) },
    );
    const oldT02Boot = await getBootstrap(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/bootstrap?tableId=T02&sig=${t02v1Sig}`),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(oldT02Boot.status).toBe(403);
  });

  it("verifies Telegram secret token and opaque 15-byte cb:<token> inline actions", async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = "tg_secret_test_123";
    const store = getStore();
    await store.setTelegramCallback("abcd1234ef56", {
      slug: DEMO_SLUG,
      action: "ack",
      targetId: "CALL-20261230-3D10",
    });

    const badTg = await postTelegramWebhook(
      makeReq("http://localhost:3000/api/webhooks/telegram", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "wrong" },
        body: JSON.stringify({}),
      }),
    );
    expect(badTg.status).toBe(401);

    const okTg = await postTelegramWebhook(
      makeReq("http://localhost:3000/api/webhooks/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "tg_secret_test_123",
        },
        body: JSON.stringify({
          callback_query: {
            id: "cq_1",
            from: { first_name: "Arjun" },
            data: "cb:abcd1234ef56",
          },
        }),
      }),
    );
    expect(okTg.status).toBe(200);

    // Reply-to-message command fallback when Privacy Mode is disabled or /command is used
    const snap = await getVenueSnapshot(DEMO_SLUG);
    await saveVenueTabUpdate(
      {
        slug: DEMO_SLUG,
        restaurantName: "Saffron",
        sheetId: "demo-saffron-courtyard",
        plan: "enterprise",
        status: "active",
        saPoolKey: "sa_01",
        ownerEmail: "o@e.com",
        ownerPhone: "",
        createdAt: new Date().toISOString(),
        notes: "",
      },
      { config: { ...snap!.config, telegramEnabled: true, telegramChatId: "-999888777" } },
    );

    const replyResolve = await postTelegramWebhook(
      makeReq("http://localhost:3000/api/webhooks/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "tg_secret_test_123",
        },
        body: JSON.stringify({
          message: {
            message_id: 99,
            from: { first_name: "Arnav" },
            chat: { id: -999888777 },
            text: "/resolved",
            reply_to_message: {
              message_id: 50,
              text: "Service Request CALL-20261230-3D10\nTable 4\nType: BILL",
            },
          },
        }),
      }),
    );
    expect(replyResolve.status).toBe(200);
    const activeAfter = await getActiveOrdersAndCalls({
      slug: DEMO_SLUG,
      restaurantName: "Saffron",
      sheetId: "demo-saffron-courtyard",
      plan: "enterprise",
      status: "active",
      saPoolKey: "sa_01",
      ownerEmail: "o@e.com",
      ownerPhone: "",
      createdAt: new Date().toISOString(),
      notes: "",
    });
    expect(activeAfter.calls.find((c) => c.callId === "CALL-20261230-3D10")?.status).toBe("resolved");

    // Ready transition sends pickup-and-serve alert with Mark Served button to Telegram staff group
    const tgSentPayloads: { url: string; body: Record<string, unknown> }[] = [];
    let nextTgMessageId = 700;
    const origFetch = globalThis.fetch;
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST_TOKEN";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes("api.telegram.org")) {
        tgSentPayloads.push({
          url: urlStr,
          body: JSON.parse(String(init?.body || "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true, result: { message_id: nextTgMessageId++ } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const kLogin = await postAuthLogin(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "kitchen", pin: "2222" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      const kAccess = kLogin.cookies.get("qr_access")?.value ?? "";
      const kCsrf = kLogin.cookies.get("qr_csrf")?.value ?? "";

      const readyRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/ORD-20261230-4A19`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${kAccess}; qr_csrf=${kCsrf}`,
            "x-csrf-token": kCsrf,
          },
          body: JSON.stringify({ status: "ready" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG, orderId: "ORD-20261230-4A19" }) },
      );
      expect(readyRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 40));

      const readyAlert = tgSentPayloads.find(
        (p) => p.url.endsWith("/sendMessage") && String(p.body.text ?? "").includes("FOOD READY TO SERVE"),
      );
      expect(readyAlert).toBeTruthy();
      const serveBtn = (
        readyAlert?.body.reply_markup as {
          inline_keyboard?: { text: string; callback_data: string }[][];
        }
      )?.inline_keyboard?.[0]?.[0];
      expect(serveBtn?.text).toBe("Mark Served");

      // Clicking "Mark Served" transitions order to served
      const serveWhRes = await postTelegramWebhook(
        makeReq("http://localhost:3000/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-telegram-bot-api-secret-token": "tg_secret_test_123",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cq_serve",
              from: { first_name: "Waiter" },
              data: serveBtn!.callback_data,
            },
          }),
        }),
      );
      expect(serveWhRes.status).toBe(200);
      const afterServe = await getActiveOrdersAndCalls({
        slug: DEMO_SLUG,
        restaurantName: "Saffron",
        sheetId: "demo-saffron-courtyard",
        plan: "enterprise",
        status: "active",
        saPoolKey: "sa_01",
        ownerEmail: "o@e.com",
        ownerPhone: "",
        createdAt: new Date().toISOString(),
        notes: "",
      });
      expect(afterServe.orders.find((o) => o.orderId === "ORD-20261230-4A19")?.status).toBe("served");

      // Unpaid served order immediately sends PAYMENT PENDING alert with Paid Cash/Card POS/UPI buttons
      await new Promise((r) => setTimeout(r, 40));
      const payAlert = tgSentPayloads.find(
        (p) => p.url.endsWith("/sendMessage") && String(p.body.text ?? "").includes("PAYMENT PENDING"),
      );
      expect(payAlert).toBeTruthy();
      const payButtons = (
        payAlert?.body.reply_markup as {
          inline_keyboard?: { text: string; callback_data: string }[][];
        }
      )?.inline_keyboard?.[0];
      const upiBtn = payButtons?.find((b) => b.text === "Paid UPI");
      expect(upiBtn).toBeTruthy();

      const payWhRes = await postTelegramWebhook(
        makeReq("http://localhost:3000/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-telegram-bot-api-secret-token": "tg_secret_test_123",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cq_pay_upi",
              from: { first_name: "Cashier" },
              data: upiBtn!.callback_data,
            },
          }),
        }),
      );
      expect(payWhRes.status).toBe(200);
      const afterPay = await getActiveOrdersAndCalls({
        slug: DEMO_SLUG,
        restaurantName: "Saffron",
        sheetId: "demo-saffron-courtyard",
        plan: "enterprise",
        status: "active",
        saPoolKey: "sa_01",
        ownerEmail: "o@e.com",
        ownerPhone: "",
        createdAt: new Date().toISOString(),
        notes: "",
      });
      const paidOrder = afterPay.orders.find((o) => o.orderId === "ORD-20261230-4A19");
      expect(paidOrder?.paymentStatus).toBe("paid");
      expect(paidOrder?.paymentMethod).toBe("upi");

      // Multi-group routing: Kitchen group gets New Order, Waiter group gets FOOD READY TO SERVE & PAYMENT PENDING
      tgSentPayloads.length = 0;
      const aLogin = await postAuthLogin(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "admin", pin: "9999" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      const aAccess = aLogin.cookies.get("qr_access")?.value ?? "";
      const aCsrf = aLogin.cookies.get("qr_csrf")?.value ?? "";

      await saveVenueTabUpdate(
        {
          slug: DEMO_SLUG,
          restaurantName: "Saffron",
          sheetId: "demo-saffron-courtyard",
          plan: "enterprise",
          status: "active",
          saPoolKey: "sa_01",
          ownerEmail: "o@e.com",
          ownerPhone: "",
          createdAt: new Date().toISOString(),
          notes: "",
        },
        {
          config: {
            ...snap!.config,
            telegramEnabled: true,
            telegramChatId: "-999888777",
            telegramKitchenChatId: "-100111",
            telegramWaiterChatId: "-100222",
          },
        },
      );

      const chatsRes = await getAdminTelegramChats(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/admin/telegram/chats`, {
          headers: { cookie: `qr_access=${aAccess}` },
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(chatsRes.status).toBe(200);
      const chatsBody = (await chatsRes.json()) as { chats: { chatId: string }[] };
      expect(chatsBody.chats.map((c) => c.chatId)).toEqual(
        expect.arrayContaining(["-999888777", "-100111", "-100222"]),
      );

      const splitOrdRes = await postStaffManualOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${aAccess}; qr_csrf=${aCsrf}`,
            "x-csrf-token": aCsrf,
          },
          body: JSON.stringify({
            tableId: "T02",
            customerName: "Split Group Guest",
            items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [] }],
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(splitOrdRes.status).toBe(201);
      const splitOrderId = ((await splitOrdRes.json()) as { orderId: string }).orderId;
      await new Promise((r) => setTimeout(r, 40));

      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-100111" &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-999888777" &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.some(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-100222" &&
            String(p.body.text ?? "").includes("New Order") &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBe(false);

      // Acting on "Start Preparing" in Chef group (-100111) automatically syncs Primary group (-999888777)
      const chefTicket = tgSentPayloads.find(
        (p) =>
          p.url.endsWith("/sendMessage") &&
          p.body.chat_id === "-100111" &&
          String(p.body.text ?? "").includes(splitOrderId),
      );
      const prepBtn = (
        chefTicket?.body.reply_markup as {
          inline_keyboard?: { text: string; callback_data: string }[][];
        }
      )?.inline_keyboard?.[0]?.find((b) => b.text === "Start Preparing");
      expect(prepBtn).toBeTruthy();

      const prepWhRes = await postTelegramWebhook(
        makeReq("http://localhost:3000/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-telegram-bot-api-secret-token": "tg_secret_test_123",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cq_prep_sync",
              from: { first_name: "ChefOne" },
              data: prepBtn!.callback_data,
              message: {
                message_id: 9991,
                chat: { id: -100111, type: "supergroup", title: "Chef" },
                text: String(chefTicket!.body.text),
                reply_markup: chefTicket!.body.reply_markup,
              },
            },
          }),
        }),
      );
      expect(prepWhRes.status).toBe(200);
      expect(
        tgSentPayloads.some(
          (p) =>
            p.url.endsWith("/editMessageText") &&
            String(p.body.chat_id) === "-999888777" &&
            String(p.body.text ?? "").includes("PREPARING (updated by ChefOne)") &&
            ((p.body.reply_markup as { inline_keyboard?: { text: string }[][] })?.inline_keyboard?.[0]?.length ?? 0) === 1 &&
            (p.body.reply_markup as { inline_keyboard?: { text: string }[][] })?.inline_keyboard?.[0]?.[0]?.text === "Mark Ready",
        ),
      ).toBe(true);

      const splitReadyRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${splitOrderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${aAccess}; qr_csrf=${aCsrf}`,
            "x-csrf-token": aCsrf,
          },
          body: JSON.stringify({ status: "ready" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG, orderId: splitOrderId }) },
      );
      expect(splitReadyRes.status).toBe(200);
      const splitServeRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${splitOrderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${aAccess}; qr_csrf=${aCsrf}`,
            "x-csrf-token": aCsrf,
          },
          body: JSON.stringify({ status: "served" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG, orderId: splitOrderId }) },
      );
      expect(splitServeRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 40));

      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-100222" &&
            String(p.body.text ?? "").includes("FOOD READY TO SERVE") &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-999888777" &&
            String(p.body.text ?? "").includes("FOOD READY TO SERVE") &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-100222" &&
            String(p.body.text ?? "").includes("PAYMENT PENDING") &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.find(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-999888777" &&
            String(p.body.text ?? "").includes("PAYMENT PENDING") &&
            String(p.body.text ?? "").includes(splitOrderId),
        ),
      ).toBeTruthy();
      expect(
        tgSentPayloads.some(
          (p) =>
            p.url.endsWith("/sendMessage") &&
            p.body.chat_id === "-100111" &&
            (String(p.body.text ?? "").includes("FOOD READY TO SERVE") ||
              String(p.body.text ?? "").includes("PAYMENT PENDING")),
        ),
      ).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      delete process.env.TELEGRAM_BOT_TOKEN;
      await saveVenueTabUpdate(
        {
          slug: DEMO_SLUG,
          restaurantName: "Saffron",
          sheetId: "demo-saffron-courtyard",
          plan: "enterprise",
          status: "active",
          saPoolKey: "sa_01",
          ownerEmail: "o@e.com",
          ownerPhone: "",
          createdAt: new Date().toISOString(),
          notes: "",
        },
        { config: snap!.config },
      );
    }
  });

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qrdine-setup-"));
  afterAll(() => {
    delete process.env.DATA_DIR;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  it("provisions a new real persistent venue via /api/setup, locks second setup, uploads local image, validates coupon, and places manual verbal order with modifiers", async () => {
    process.env.DATA_DIR = tmpDataDir;

    const statusBefore = await getSetup();
    const statusJson = (await statusBefore.json()) as { firstRunAvailable: boolean };
    expect(statusJson.firstRunAvailable).toBe(true);

    const setupRes = await postSetup(
      makeReq("http://localhost:3000/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurantName: "Cedar Bistro",
          slug: "cedar-bistro",
          ownerEmail: "owner@cedar.example",
          sheetId: "local",
          currencyCode: "USD",
          timezone: "America/New_York",
          taxPercent: 8,
          tableCount: 4,
          roomCount: 2,
          adminPin: "4455",
          staffPin: "1122",
          kitchenPin: "3344",
          includeSampleMenu: true,
        }),
      }),
    );
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as { sampleQrPath: string; ok: boolean };
    expect(setupBody.ok).toBe(true);
    expect(setupBody.sampleQrPath).toContain("/r/cedar-bistro/t/T01?sig=");

    const access = setupRes.cookies.get("qr_access")?.value ?? "";
    const csrf = setupRes.cookies.get("qr_csrf")?.value ?? "";
    expect(access).toBeTruthy();

    // Second unauthenticated /setup must be locked (403)
    const lockRes = await postSetup(
      makeReq("http://localhost:3000/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurantName: "Another",
          slug: "another-venue",
          ownerEmail: "a@b.com",
          sheetId: "local",
        }),
      }),
    );
    expect(lockRes.status).toBe(403);

    // Add coupon & upload dish image to local validated storage
    const couponRes = await putAdminCoupons(
      makeReq("http://localhost:3000/api/r/cedar-bistro/admin/coupons", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_access=${access}; qr_csrf=${csrf}`,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify([
          {
            code: "WELCOME20",
            discountType: "percent",
            discountValue: 20,
            minOrderAmount: 100,
            maxDiscount: 80,
            expiresAt: "",
            active: true,
          },
        ]),
      }),
      { params: Promise.resolve({ slug: "cedar-bistro" }) },
    );
    expect(couponRes.status).toBe(200);

    const sigParam = new URL(setupBody.sampleQrPath, "http://localhost:3000").searchParams.get("sig")!;
    const valCoupon = await postValidateCoupon(
      makeReq("http://localhost:3000/api/r/cedar-bistro/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tableId: "T01",
          sig: sigParam,
          couponCode: "WELCOME20",
          subtotal: 320,
        }),
      }),
      { params: Promise.resolve({ slug: "cedar-bistro" }) },
    );
    expect(valCoupon.status).toBe(200);
    const valJson = (await valCoupon.json()) as { discountAmount: number };
    expect(valJson.discountAmount).toBe(64);

    // Staff manual verbal order with required modifier (ITM-002 has required "portion" group)
    const manualRes = await postStaffManualOrder(
      makeReq("http://localhost:3000/api/r/cedar-bistro/staff/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_access=${access}; qr_csrf=${csrf}`,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          tableId: "R101",
          customerName: "Room Guest",
          items: [{ itemId: "ITM-002", qty: 1, selectedModifierIds: ["large"] }],
        }),
      }),
      { params: Promise.resolve({ slug: "cedar-bistro" }) },
    );
    expect(manualRes.status).toBe(201);

    // Local image upload + serve check
    const fd = new FormData();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    fd.append("file", new File([pngBytes], "dish.png", { type: "image/png" }));
    const upReq = new NextRequest(new URL("http://localhost:3000/api/r/cedar-bistro/admin/upload"), {
      method: "POST",
      headers: {
        cookie: `qr_access=${access}; qr_csrf=${csrf}`,
        "x-csrf-token": csrf,
      },
      body: fd,
    });
    const upRes = await postAdminUpload(upReq, {
      params: Promise.resolve({ slug: "cedar-bistro" }),
    });
    expect(upRes.status).toBe(201);
    const { url } = (await upRes.json()) as { url: string };
    const filePart = url.split("/").pop()!;
    const serveRes = await getUploadFile(
      makeReq(`http://localhost:3000${url}`),
      { params: Promise.resolve({ slug: "cedar-bistro", filename: filePart }) },
    );
    expect(serveRes.status).toBe(200);
    expect(serveRes.headers.get("content-type")).toBe("image/png");

    // Telegram test endpoint requires TELEGRAM_BOT_TOKEN and admin auth
    const prevTgTok = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    const tgTestNoToken = await postAdminTelegramTest(
      makeReq("http://localhost:3000/api/r/cedar-bistro/admin/telegram/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_access=${access}; qr_csrf=${csrf}`,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({ chatId: "-100123456" }),
      }),
      { params: Promise.resolve({ slug: "cedar-bistro" }) },
    );
    expect(tgTestNoToken.status).toBe(400);
    if (prevTgTok !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgTok;

    // Vendor sheet-kit & create-sheet checks
    process.env.VENDOR_ADMIN_SECRET = "dev-vendor-secret-change-me";
    const vLogin = await postVendorLogin(
      makeReq("http://localhost:3000/api/vendor/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: "dev-vendor-secret-change-me" }),
      }),
    );
    const vCookie = vLogin.cookies.get("qr_vendor_session")?.value ?? "";
    const vCsrf = vLogin.cookies.get("qr_csrf")?.value ?? "";

    const kitRes = await getVendorSheetKit(
      makeReq("http://localhost:3000/api/vendor/sheet-kit", {
        headers: { cookie: `qr_vendor_session=${vCookie}` },
      }),
    );
    expect(kitRes.status).toBe(200);
    const kitJson = (await kitRes.json()) as {
      appsScript: string;
      templates: { name: string; content: string }[];
    };
    expect(kitJson.appsScript).toContain("createVenueSheet");
    expect(kitJson.templates).toHaveLength(10);

    const prevPool = process.env.GOOGLE_SA_POOL_JSON;
    delete process.env.GOOGLE_SA_POOL_JSON;
    const createSheetRes = await postVendorCreateSheet(
      makeReq("http://localhost:3000/api/vendor/create-sheet", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_vendor_session=${vCookie}; qr_csrf=${vCsrf}`,
          "x-csrf-token": vCsrf,
        },
        body: JSON.stringify({ title: "Test Venue Sheet" }),
      }),
    );
    expect(createSheetRes.status).toBe(400);
    if (prevPool !== undefined) process.env.GOOGLE_SA_POOL_JSON = prevPool;

    // Persistent sheetId:"local" venue multi-group Telegram save + guest routing verification
    const localPayloads: { chat_id?: string; text?: string }[] = [];
    const origFetchLocal = globalThis.fetch;
    process.env.TELEGRAM_BOT_TOKEN = "123456:LOCAL_TEST";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.includes("api.telegram.org")) {
        localPayloads.push(JSON.parse(String(init?.body || "{}")) as { chat_id?: string; text?: string });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 901 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetchLocal(input, init);
    }) as typeof fetch;

    try {
      // Simulate /ping in two groups so Detect Groups records & persists them on disk
      await postTelegramWebhook(
        makeReq("http://localhost:3000/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-telegram-bot-api-secret-token": "tg_secret_test_123",
          },
          body: JSON.stringify({
            message: {
              message_id: 10,
              from: { first_name: "Chef" },
              chat: { id: -555002, type: "supergroup", title: "Cedar Chef Group" },
              text: "/ping",
            },
          }),
        }),
      );
      await postTelegramWebhook(
        makeReq("http://localhost:3000/api/webhooks/telegram", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-telegram-bot-api-secret-token": "tg_secret_test_123",
          },
          body: JSON.stringify({
            message: {
              message_id: 11,
              from: { first_name: "Waiter" },
              chat: { id: -555003, type: "supergroup", title: "Cedar Waiter Group" },
              text: "/ping",
            },
          }),
        }),
      );
      expect(
        localPayloads.some(
          (p) => String(p.chat_id) === "-555002" && String(p.text ?? "").includes("Group detected: Cedar Chef Group"),
        ),
      ).toBe(true);

      const saveTgRes = await putAdminSettings(
        makeReq("http://localhost:3000/api/r/cedar-bistro/admin/settings", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            telegramChatId: "-555001",
            telegramKitchenChatId: "-555002",
            telegramWaiterChatId: "-555003",
            telegramEnabled: true,
            paymentMode: "both",
            paymentProvider: "upi_static",
            upiVpa: "cedar@okaxis",
            upiQrUrl: "/api/uploads/cedar-bistro/dish.png",
          }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(saveTgRes.status).toBe(200);

      // Bypass cache to prove saved fields live on disk in venues/cedar-bistro.json
      const diskSnap = await getVenueSnapshot("cedar-bistro", true);
      expect(diskSnap?.config.telegramKitchenChatId).toBe("-555002");
      expect(diskSnap?.config.telegramWaiterChatId).toBe("-555003");
      expect(diskSnap?.config.upiVpa).toBe("cedar@okaxis");
      expect(diskSnap?.config.upiQrUrl).toBe("/api/uploads/cedar-bistro/dish.png");

      const cedarBoot = await getBootstrap(
        makeReq(
          `http://localhost:3000/api/r/cedar-bistro/bootstrap?tableId=T01&sig=${encodeURIComponent(sigParam)}`,
        ),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(cedarBoot.status).toBe(200);
      const bootJson = (await cedarBoot.json()) as {
        venue: { upiVpa: string; upiQrUrl: string; paymentMode: string };
      };
      expect(bootJson.venue.upiVpa).toBe("cedar@okaxis");
      expect(bootJson.venue.upiQrUrl).toBe("/api/uploads/cedar-bistro/dish.png");

      const chatsAfterRestart = await getAdminTelegramChats(
        makeReq("http://localhost:3000/api/r/cedar-bistro/admin/telegram/chats", {
          headers: { cookie: `qr_access=${access}` },
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(chatsAfterRestart.status).toBe(200);
      const chatsList = ((await chatsAfterRestart.json()) as { chats: { chatId: string; title: string }[] }).chats;
      expect(chatsList.find((c) => c.chatId === "-555002")?.title).toBe("Cedar Chef Group");
      expect(chatsList.find((c) => c.chatId === "-555003")?.title).toBe("Cedar Waiter Group");

      localPayloads.length = 0;
      const callRes = await postWaiterCall(
        makeReq("http://localhost:3000/api/r/cedar-bistro/waiter-calls", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "cedar-call-1",
          },
          body: JSON.stringify({
            tableId: "T01",
            sig: sigParam,
            requestType: "waiter",
            note: "Table check",
          }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(callRes.status).toBe(201);

      const itm2 = diskSnap!.menu.find((m) => m.itemId === "ITM-002")!;
      const largeDelta = itm2.modifiers.flatMap((g) => g.options).find((o) => o.id === "large")?.delta ?? 0;
      const guestOrdRes = await postOrder(
        makeReq("http://localhost:3000/api/r/cedar-bistro/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "cedar-ord-1",
          },
          body: JSON.stringify({
            tableId: "T01",
            sig: sigParam,
            customerName: "Cedar Guest",
            customerPhone: "9811001122",
            paymentPreference: "online",
            upiRef: "UTR4123456789",
            upiPaidConfirmed: true,
            items: [
              {
                itemId: "ITM-002",
                qty: 1,
                selectedModifierIds: ["large"],
                clientUnitPrice: itm2.price + largeDelta,
              },
            ],
          }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(guestOrdRes.status).toBe(201);
      const guestOrdBody = (await guestOrdRes.json()) as {
        orderId: string;
        status: string;
        paymentStatus: string;
      };
      expect(guestOrdBody.status).toBe("pending");
      expect(guestOrdBody.paymentStatus).toBe("unpaid");

      await new Promise((r) => setTimeout(r, 40));
      expect(localPayloads.some((p) => p.chat_id === "-555003" && String(p.text ?? "").includes("Service Request"))).toBe(true);
      expect(localPayloads.some((p) => p.chat_id === "-555001" && String(p.text ?? "").includes("Service Request"))).toBe(true);
      expect(localPayloads.some((p) => p.chat_id === "-555002" && String(p.text ?? "").includes("Service Request"))).toBe(false);
      expect(
        localPayloads.some(
          (p) =>
            p.chat_id === "-555002" &&
            String(p.text ?? "").includes("New Order") &&
            String(p.text ?? "").includes("VERIFY UPI · Ref: UTR4123456789"),
        ),
      ).toBe(true);
      expect(
        localPayloads.some(
          (p) =>
            p.chat_id === "-555001" &&
            String(p.text ?? "").includes("New Order") &&
            String(p.text ?? "").includes("VERIFY UPI · Ref: UTR4123456789"),
        ),
      ).toBe(true);
      expect(localPayloads.some((p) => p.chat_id === "-555003" && String(p.text ?? "").includes("New Order"))).toBe(false);

      // Ready -> Serve UPI order -> Waiter & Primary receive VERIFY UPI PAYMENT with UPI Verified first + fallback Cash/Card
      const readyUpiRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/cedar-bistro/staff/orders/${guestOrdBody.orderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ status: "ready" }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro", orderId: guestOrdBody.orderId }) },
      );
      expect(readyUpiRes.status).toBe(200);
      const serveUpiRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/cedar-bistro/staff/orders/${guestOrdBody.orderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ status: "served" }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro", orderId: guestOrdBody.orderId }) },
      );
      expect(serveUpiRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 40));
      const verifyPayAlert = localPayloads.find(
        (p) =>
          p.chat_id === "-555003" &&
          String(p.text ?? "").includes("VERIFY UPI PAYMENT") &&
          String(p.text ?? "").includes("Guest: Cedar Guest (9811001122)"),
      ) as { reply_markup?: { inline_keyboard?: { text: string }[][] } } | undefined;
      expect(verifyPayAlert).toBeTruthy();
      expect(
        verifyPayAlert?.reply_markup?.inline_keyboard?.[0]?.map((b) => b.text),
      ).toEqual(["UPI Verified", "Paid Cash", "Paid Card POS"]);

      // Staff snapshot exposes upiVpa and upiQrUrl so Waiter POS can render both Static & Dynamic QR
      const staffSnapRes = await getStaffSnapshotRoute(
        makeReq("http://localhost:3000/api/r/cedar-bistro/staff/snapshot", {
          headers: { cookie: `qr_access=${access}` },
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(staffSnapRes.status).toBe(200);
      const staffSnapJson = (await staffSnapRes.json()) as {
        venue: { upiVpa: string; upiQrUrl: string };
      };
      expect(staffSnapJson.venue.upiVpa).toBe("cedar@okaxis");
      expect(staffSnapJson.venue.upiQrUrl).toBe("/api/uploads/cedar-bistro/dish.png");

      // Staff verifies Soundbox / Business app and marks UPI confirmed
      const confirmUpiRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/cedar-bistro/staff/orders/${guestOrdBody.orderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ paymentStatus: "paid", paymentMethod: "upi" }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro", orderId: guestOrdBody.orderId }) },
      );
      expect(confirmUpiRes.status).toBe(200);
      expect(((await confirmUpiRes.json()) as { paymentStatus: string }).paymentStatus).toBe("paid");

      // Changing payment type on settled/UPI order to Card POS clears stale UPI Ref cleanly
      const switchMethodRes = await patchStaffOrder(
        makeReq(`http://localhost:3000/api/r/cedar-bistro/staff/orders/${guestOrdBody.orderId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ paymentMethod: "card_pos" }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro", orderId: guestOrdBody.orderId }) },
      );
      expect(switchMethodRes.status).toBe(200);
      const switchMethodBody = (await switchMethodRes.json()) as {
        paymentMethod: string;
        paymentTxnId: string;
      };
      expect(switchMethodBody.paymentMethod).toBe("card_pos");
      expect(switchMethodBody.paymentTxnId).toBe("");

      // Fresh/incognito QR scans on the same table must NEVER receive previous orders from server
      const cedarSnap = await getVenueSnapshot("cedar-bistro");
      const cedarT01 = cedarSnap!.tables.find((t) => t.tableId === "T01")!;
      const cedarT01Sig = signTableQr(cedarSnap!.config.qrSecret, "cedar-bistro", "T01", cedarT01.qrVersion);
      const tableOrdersRes = await getTableOrders(
        makeReq(`http://localhost:3000/api/r/cedar-bistro/table-orders?tableId=T01&sig=${cedarT01Sig}`),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(tableOrdersRes.status).toBe(200);
      expect(await tableOrdersRes.json()).toEqual({ enabled: false, orders: [] });

      // Separate payment API secret vs webhook signing secret (Stripe whsec_...)
      const stripeCfgRes = await putAdminSettings(
        makeReq("http://localhost:3000/api/r/cedar-bistro/admin/settings", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${access}; qr_csrf=${csrf}`,
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            paymentProvider: "stripe",
            payBeforeKitchen: true,
            paymentSecretPlain: "sk_test_api_secret_only",
            paymentWebhookSecretPlain: "whsec_separate_webhook_secret",
          }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(stripeCfgRes.status).toBe(200);

      const cedarItm = cedarSnap!.menu.find((m) => m.itemId === "ITM-002") ?? cedarSnap!.menu[0]!;
      const cedarReqMods = cedarItm.modifiers
        .filter((g) => g.required)
        .map((g) => g.options[0]!.id);
      const cedarDelta = cedarItm.modifiers
        .flatMap((g) => g.options)
        .filter((o) => cedarReqMods.includes(o.id))
        .reduce((s, o) => s + o.delta, 0);

      const stripeOrdRes = await postOrder(
        makeReq("http://localhost:3000/api/r/cedar-bistro/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "stripe-sep-wh-0001",
          },
          body: JSON.stringify({
            tableId: "T01",
            sig: cedarT01Sig,
            customerName: "Stripe Guest",
            customerPhone: "9811002233",
            paymentPreference: "online",
            items: [
              {
                itemId: cedarItm.itemId,
                qty: 1,
                selectedModifierIds: cedarReqMods,
                clientUnitPrice: cedarItm.price + cedarDelta,
              },
            ],
          }),
        }),
        { params: Promise.resolve({ slug: "cedar-bistro" }) },
      );
      expect(stripeOrdRes.status).toBe(201);
      const stripeOrd = (await stripeOrdRes.json()) as {
        orderId: string;
        trackerToken: string;
      };
      await getStore().setIntentIndex("pi_separate_wh_1", {
        slug: "cedar-bistro",
        orderId: stripeOrd.orderId,
      });

      const stripePayload = JSON.stringify({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_separate_wh_1", latest_charge: "ch_123" } },
      });
      const ts = Math.floor(Date.now() / 1000);
      const sigWithApiKey = crypto
        .createHmac("sha256", "sk_test_api_secret_only")
        .update(`${ts}.${stripePayload}`)
        .digest("hex");
      const sigWithWhSec = crypto
        .createHmac("sha256", "whsec_separate_webhook_secret")
        .update(`${ts}.${stripePayload}`)
        .digest("hex");

      const wrongSigRes = await postPaymentWebhook(
        makeReq("http://localhost:3000/api/webhooks/payments/stripe/cedar-bistro", {
          method: "POST",
          headers: { "stripe-signature": `t=${ts},v1=${sigWithApiKey}` },
          body: stripePayload,
        }),
        { params: Promise.resolve({ provider: "stripe", slug: "cedar-bistro" }) },
      );
      expect(wrongSigRes.status).toBe(401);

      const goodSigRes = await postPaymentWebhook(
        makeReq("http://localhost:3000/api/webhooks/payments/stripe/cedar-bistro", {
          method: "POST",
          headers: { "stripe-signature": `t=${ts},v1=${sigWithWhSec}` },
          body: stripePayload,
        }),
        { params: Promise.resolve({ provider: "stripe", slug: "cedar-bistro" }) },
      );
      expect(goodSigRes.status).toBe(200);
    } finally {
      globalThis.fetch = origFetchLocal;
      if (prevTgTok !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgTok;
      else delete process.env.TELEGRAM_BOT_TOKEN;
    }
  });

  it("enforces roomServiceEnabled=false on orders, waiter-calls, and coupons, and deduplicates concurrent idempotency bursts", async () => {
    const demoSnap = await getVenueSnapshot(DEMO_SLUG);
    expect(demoSnap).toBeTruthy();
    const demoTenant = {
      slug: DEMO_SLUG,
      restaurantName: demoSnap!.config.restaurantName,
      sheetId: "demo-saffron-courtyard",
      plan: "enterprise" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "owner@example.com",
      ownerPhone: "",
      createdAt: "2026-12-01T08:00:00.000Z",
      notes: "",
    };

    const roomTable = demoSnap!.tables.find((t) => t.tableId === "R201")!;
    const roomSig = signTableQr(demoSnap!.config.qrSecret, DEMO_SLUG, "R201", roomTable.qrVersion);
    const t02Table = demoSnap!.tables.find((t) => t.tableId === "T02")!;
    const t02Sig = signTableQr(demoSnap!.config.qrSecret, DEMO_SLUG, "T02", t02Table.qrVersion);
    const burstKey = "99999999-8888-4777-8666-555555555555";
    const beforeOrders = await getActiveOrdersAndCalls(demoTenant);
    const prevCount = beforeOrders.orders.length;

    // 5 concurrent POST /orders with the same Idempotency-Key must create strictly 1 order
    const burstResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        postOrder(
          makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": burstKey },
            body: JSON.stringify({
              tableId: "T01",
              sig,
              customerName: "Burst Guest",
              customerPhone: "9811000002",
              paymentPreference: "counter",
              items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: 95, note: "" }],
            }),
          }),
          { params: Promise.resolve({ slug: DEMO_SLUG }) },
        ),
      ),
    );
    expect(burstResponses.every((r) => r.status === 201)).toBe(true);
    const burstBodies = await Promise.all(
      burstResponses.map((r) => r.json() as Promise<{ orderId: string }>),
    );
    const uniqueOrderIds = new Set(burstBodies.map((b) => b.orderId));
    expect(uniqueOrderIds.size).toBe(1);
    const afterOrders = await getActiveOrdersAndCalls(demoTenant);
    expect(afterOrders.orders.length).toBe(prevCount + 1);

    // Concurrent waiter-call retries with same Idempotency-Key return 201 without hitting 429 cooldown
    const callBurstKey = "77777777-6666-4555-8444-333333333333";
    const callBurstResponses = await Promise.all(
      Array.from({ length: 3 }, () =>
        postWaiterCall(
          makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/waiter-calls`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": callBurstKey },
            body: JSON.stringify({ tableId: "T02", sig: t02Sig, requestType: "clean" }),
          }),
          { params: Promise.resolve({ slug: DEMO_SLUG }) },
        ),
      ),
    );
    expect(callBurstResponses.every((r) => r.status === 201)).toBe(true);
    const callBodies = await Promise.all(
      callBurstResponses.map((r) => r.json() as Promise<{ callId: string }>),
    );
    expect(new Set(callBodies.map((b) => b.callId)).size).toBe(1);

    // When roomServiceEnabled is false, room QRs must be rejected across bootstrap, orders, waiter-calls, and coupon validate
    await saveVenueTabUpdate(demoTenant, {
      config: { ...demoSnap!.config, roomServiceEnabled: false },
    });

    try {
      const bootRoomRes = await getBootstrap(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/bootstrap?tableId=R201&sig=${roomSig}`),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(bootRoomRes.status).toBe(403);
      expect(((await bootRoomRes.json()) as { error: { code: string } }).error.code).toBe("ROOM_SERVICE_DISABLED");

      const ordRoomRes = await postOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": "room-disabled-ord-1" },
          body: JSON.stringify({
            tableId: "R201",
            sig: roomSig,
            customerName: "Room Guest",
            customerPhone: "9811000003",
            paymentPreference: "counter",
            items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: 95, note: "" }],
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(ordRoomRes.status).toBe(403);
      expect(((await ordRoomRes.json()) as { error: { code: string } }).error.code).toBe("ROOM_SERVICE_DISABLED");

      const callRoomRes = await postWaiterCall(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/waiter-calls`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": "room-disabled-call-1" },
          body: JSON.stringify({ tableId: "R201", sig: roomSig, requestType: "waiter" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(callRoomRes.status).toBe(403);
      expect(((await callRoomRes.json()) as { error: { code: string } }).error.code).toBe("ROOM_SERVICE_DISABLED");

      const couponRoomRes = await postValidateCoupon(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/coupons/validate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tableId: "R201",
            sig: roomSig,
            couponCode: "COURTYARD10",
            subtotal: 500,
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(couponRoomRes.status).toBe(403);
      expect(((await couponRoomRes.json()) as { error: { code: string } }).error.code).toBe("ROOM_SERVICE_DISABLED");
    } finally {
      await saveVenueTabUpdate(demoTenant, {
        config: { ...demoSnap!.config, roomServiceEnabled: true },
      });
    }
  });
});

describe("Audit Regression API Integration Checks", () => {
  it("handles Stripe checkout.session.completed (null payment_intent at creation) and charge.refunded", async () => {
    const { POST: postOrder } = await import("@/app/api/r/[slug]/orders/route");
    const { POST: postCreateIntent } = await import("@/app/api/r/[slug]/payments/create-intent/route");
    const { encryptSecret } = await import("@/lib/security/crypto");

    const demoSnap = await getVenueSnapshot(DEMO_SLUG, true);
    const demoTenant = {
      slug: DEMO_SLUG,
      restaurantName: "Saffron Courtyard",
      sheetId: `demo-${DEMO_SLUG}`,
      plan: "enterprise" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: new Date().toISOString(),
      notes: "",
    };

    const stripeWebhookSecret = "whsec_stripe_audit_secret_123";
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("api.stripe.com/v1/checkout/sessions")) {
        return new Response(
          JSON.stringify({
            id: "cs_test_null_pi_001",
            url: "https://checkout.stripe.com/c/pay/cs_test_null_pi_001",
            payment_intent: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return origFetch(input);
    }) as typeof fetch;

    try {
      await saveVenueTabUpdate(demoTenant, {
        config: {
          ...demoSnap!.config,
          paymentMode: "online_only",
          payBeforeKitchen: true,
          paymentProvider: "stripe",
          paymentKeyId: "pk_test_demo",
          paymentSecretEnc: encryptSecret("sk_test_demo_stripe"),
          paymentWebhookSecretEnc: encryptSecret(stripeWebhookSecret),
        },
      });

      const t01Sig = signTableQr(demoSnap!.config.qrSecret, DEMO_SLUG, "T01", 1);
      const itm301 = demoSnap!.menu.find((m) => m.itemId === "ITM-301")!;
      const ordRes = await postOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "idempotency-key": `idem-stripe-${Date.now()}`,
          },
          body: JSON.stringify({
            tableId: "T01",
            sig: t01Sig,
            customerName: "Stripe Guest",
            customerPhone: "9988776655",
            paymentPreference: "online",
            items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: itm301.price }],
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(ordRes.status).toBe(201);
      const ord = (await ordRes.json()) as { orderId: string; trackerToken: string; status: string };
      expect(ord.orderId).toMatch(/^ORD-\d{8}-[0-9A-F]{8}$/);
      expect(ord.status).toBe("awaiting_payment");

      const piRes = await postCreateIntent(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/payments/create-intent`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "idempotency-key": `idem-pi-stripe-${Date.now()}`,
          },
          body: JSON.stringify({
            orderId: ord.orderId,
            trackerToken: ord.trackerToken,
            provider: "stripe",
            returnUrl: `http://localhost:3000/r/${DEMO_SLUG}/t/T01`,
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(piRes.status, JSON.stringify(await piRes.clone().json())).toBe(200);
      expect((await piRes.json()) as { intentId: string }).toMatchObject({
        intentId: "cs_test_null_pi_001",
      });

      const signStripe = (payload: string) => {
        const ts = Math.floor(Date.now() / 1000);
        const v1 = crypto
          .createHmac("sha256", stripeWebhookSecret)
          .update(`${ts}.${payload}`)
          .digest("hex");
        return `t=${ts},v1=${v1}`;
      };

      const completedPayload = JSON.stringify({
        id: "evt_stripe_cs_done_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_null_pi_001",
            payment_status: "paid",
            payment_intent: "pi_test_resolved_456",
            metadata: { orderId: ord.orderId, slug: DEMO_SLUG },
          },
        },
      });
      const completedWh = await postPaymentWebhook(
        makeReq(`http://localhost:3000/api/webhooks/payments/stripe/${DEMO_SLUG}`, {
          method: "POST",
          headers: { "stripe-signature": signStripe(completedPayload) },
          body: completedPayload,
        }),
        { params: Promise.resolve({ provider: "stripe", slug: DEMO_SLUG }) },
      );
      expect(completedWh.status).toBe(200);
      expect(await completedWh.json()).toEqual({ ok: true });

      const { getOrderById } = await import("@/lib/sheets/venue-service");
      const afterPay = await getOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders/${ord.orderId}?token=${ord.trackerToken}`),
        { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
      );
      expect(await afterPay.json()).toMatchObject({
        status: "pending",
        paymentStatus: "paid",
      });
      expect(await getOrderById(demoTenant, ord.orderId)).toMatchObject({
        status: "pending",
        paymentStatus: "paid",
        paymentTxnId: "pi_test_resolved_456",
      });

      const refundPayload = JSON.stringify({
        id: "evt_stripe_refund_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_test_999",
            payment_intent: "pi_test_resolved_456",
          },
        },
      });
      const refundWh = await postPaymentWebhook(
        makeReq(`http://localhost:3000/api/webhooks/payments/stripe/${DEMO_SLUG}`, {
          method: "POST",
          headers: { "stripe-signature": signStripe(refundPayload) },
          body: refundPayload,
        }),
        { params: Promise.resolve({ provider: "stripe", slug: DEMO_SLUG }) },
      );
      expect(refundWh.status).toBe(200);

      const afterRefund = await getOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders/${ord.orderId}?token=${ord.trackerToken}`),
        { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
      );
      expect(await afterRefund.json()).toMatchObject({ paymentStatus: "refunded" });
    } finally {
      globalThis.fetch = origFetch;
      await saveVenueTabUpdate(demoTenant, { config: demoSnap!.config });
    }
  });

  it("blocks invalid online preference, rejects suspended tenants on auth/coupon, enforces cancellation state & Telegram pay rejection, and supports master sheet creation + non-locking setup failure", async () => {
    const { vi } = await import("vitest");
    const { POST: postOrder } = await import("@/app/api/r/[slug]/orders/route");
    const { PATCH: patchVendorTenants, POST: postVendorTenants } = await import("@/app/api/vendor/tenants/route");
    const sheetPool = await import("@/lib/sheets/pool");
    const demoSnap = await getVenueSnapshot(DEMO_SLUG, true);
    const demoTenant = {
      slug: DEMO_SLUG,
      restaurantName: "Saffron Courtyard",
      sheetId: `demo-${DEMO_SLUG}`,
      plan: "enterprise" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: new Date().toISOString(),
      notes: "",
    };

    // 1) Reject online preference when provider === none and no UPI configured
    try {
      await saveVenueTabUpdate(demoTenant, {
        config: {
          ...demoSnap!.config,
          paymentMode: "both",
          paymentProvider: "none",
          upiVpa: "",
          upiQrUrl: "",
        },
      });
      const t01Sig = signTableQr(demoSnap!.config.qrSecret, DEMO_SLUG, "T01", 1);
      const itm301 = demoSnap!.menu.find((m) => m.itemId === "ITM-301")!;
      const badOnline = await postOrder(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "idempotency-key": `idem-no-pay-${Date.now()}`,
          },
          body: JSON.stringify({
            tableId: "T01",
            sig: t01Sig,
            customerName: "Test Guest",
            customerPhone: "9876543210",
            paymentPreference: "online",
            items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: itm301.price }],
          }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(badOnline.status).toBe(400);
      expect(((await badOnline.json()) as { error: { code: string } }).error.code).toBe("PAYMENT_MODE_DISABLED");
    } finally {
      await saveVenueTabUpdate(demoTenant, { config: demoSnap!.config });
    }

    // 2) Cancellation state guard + Telegram rejecting paid on cancelled order
    const t01Sig = signTableQr(demoSnap!.config.qrSecret, DEMO_SLUG, "T01", 1);
    const itm301 = demoSnap!.menu.find((m) => m.itemId === "ITM-301")!;
    const ordRes = await postOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "idempotency-key": `idem-cancel-${Date.now()}`,
        },
        body: JSON.stringify({
          tableId: "T01",
          sig: t01Sig,
          customerName: "Cancel Guest",
          customerPhone: "9876543211",
          paymentPreference: "counter",
          items: [{ itemId: "ITM-301", qty: 1, selectedModifierIds: [], clientUnitPrice: itm301.price }],
        }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    expect(ordRes.status).toBe(201);
    const ord = (await ordRes.json()) as { orderId: string; trackerToken: string };

    const loginRes = await postAuthLogin(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "admin", pin: "9999" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG }) },
    );
    const access = loginRes.cookies.get("qr_access")?.value ?? "";
    const csrf = loginRes.cookies.get("qr_csrf")?.value ?? "";

    const cancelRes = await patchStaffOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${ord.orderId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_access=${access}; qr_csrf=${csrf}`,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({ status: "cancelled" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(cancelRes.status).toBe(200);

    const invalidPrep = await patchStaffOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/staff/orders/${ord.orderId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          cookie: `qr_access=${access}; qr_csrf=${csrf}`,
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({ status: "preparing" }),
      }),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(invalidPrep.status).toBe(409);

    process.env.TELEGRAM_WEBHOOK_SECRET = "tg_secret_cancel_test";
    const store = getStore();
    await store.setTelegramCallback("cancelpay01", {
      slug: DEMO_SLUG,
      targetId: ord.orderId,
      action: "pay_cash",
    });
    const tgPayCancelled = await postTelegramWebhook(
      makeReq("http://localhost:3000/api/webhooks/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "tg_secret_cancel_test",
        },
        body: JSON.stringify({
          callback_query: {
            id: "cq_cancel_1",
            from: { first_name: "Waiter" },
            data: "cb:cancelpay01",
            message: { chat: { id: -100111 }, message_id: 55 },
          },
        }),
      }),
    );
    expect(tgPayCancelled.status).toBe(200);
    const ordAfterTg = await getOrder(
      makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/orders/${ord.orderId}?token=${ord.trackerToken}`),
      { params: Promise.resolve({ slug: DEMO_SLUG, orderId: ord.orderId }) },
    );
    expect(await ordAfterTg.json()).toMatchObject({ status: "cancelled", paymentStatus: "unpaid" });

    // 3) Suspended tenant check on auth/login + coupons/validate
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qrdine-audit-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    process.env.VENDOR_ADMIN_SECRET = "dev-vendor-secret-change-me";
    try {
      const vLogin = await postVendorLogin(
        makeReq("http://localhost:3000/api/vendor/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: "dev-vendor-secret-change-me" }),
        }),
      );
      const vCookie = vLogin.cookies.get("qr_vendor_session")?.value ?? "";
      const vCsrf = vLogin.cookies.get("qr_csrf")?.value ?? "";

      // Failed Sheet migration on /api/setup must NOT lock out /setup
      const prevPoolEnv = process.env.GOOGLE_SA_POOL_JSON;
      const prevMasterId = process.env.MASTER_DIRECTORY_SHEET_ID;
      process.env.GOOGLE_SA_POOL_JSON = JSON.stringify({
        sa_01: { client_email: "sa@test.iam.gserviceaccount.com", private_key: "dummy" },
      });
      process.env.MASTER_DIRECTORY_SHEET_ID = "master-dir-test-1";
      const poolCfgSpy = vi.spyOn(sheetPool, "isGoogleSheetsConfigured").mockReturnValue(true);
      const sheetsMock = {
        spreadsheets: {
          get: vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { code: 403 })),
          create: vi.fn().mockResolvedValue({ data: { spreadsheetId: "new-master-sheet-1" } }),
          values: {
            get: vi.fn().mockResolvedValue({
              data: {
                values: [
                  [
                    "slug",
                    "restaurant_name",
                    "sheet_id",
                    "plan",
                    "status",
                    "sa_pool_key",
                    "owner_email",
                    "owner_phone",
                    "created_at",
                    "notes",
                  ],
                ],
              },
            }),
          },
        },
      };
      const sheetsClientSpy = vi.spyOn(sheetPool, "getSheetsClient").mockReturnValue(sheetsMock as never);
      const failSetup = await postSetup(
        makeReq("http://localhost:3000/api/setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantName: "Unshared Sheet Venue",
            slug: "unshared-venue",
            ownerEmail: "o@u.com",
            sheetId: "unshared-sheet-id-1234567890",
          }),
        }),
      );
      expect(failSetup.status).toBe(400);
      expect(((await failSetup.json()) as { error: { code: string } }).error.code).toBe("SHEET_SETUP_FAILED");

      // Setup must still remain unlocked after migration failure
      const setupAfterFail = await getSetup();
      expect(((await setupAfterFail.json()) as { firstRunAvailable: boolean }).firstRunAvailable).toBe(true);

      // create-sheet kind:"master" initializes Master Directory cleanly
      const masterInitSpy = vi
        .spyOn(sheetPool, "initializeMasterDirectorySheet")
        .mockResolvedValue({
          spreadsheetTitle: "Master Directory",
          tabsCreated: ["Tenants", "Platform_Audit"],
        });
      const masterRes = await postVendorCreateSheet(
        makeReq("http://localhost:3000/api/vendor/create-sheet", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_vendor_session=${vCookie}; qr_csrf=${vCsrf}`,
            "x-csrf-token": vCsrf,
          },
          body: JSON.stringify({ title: "Master Directory", kind: "master" }),
        }),
      );
      expect(masterRes.status).toBe(201);
      expect(await masterRes.json()).toMatchObject({
        spreadsheetId: "new-master-sheet-1",
      });
      expect(masterInitSpy).toHaveBeenCalledWith("new-master-sheet-1", expect.any(String));
      masterInitSpy.mockRestore();
      sheetsClientSpy.mockRestore();
      poolCfgSpy.mockRestore();
      if (prevPoolEnv !== undefined) process.env.GOOGLE_SA_POOL_JSON = prevPoolEnv;
      else delete process.env.GOOGLE_SA_POOL_JSON;
      if (prevMasterId !== undefined) process.env.MASTER_DIRECTORY_SHEET_ID = prevMasterId;
      else delete process.env.MASTER_DIRECTORY_SHEET_ID;

      // Create local venue and suspend it -> auth/login & coupons/validate must 403
      const createLocal = await postVendorTenants(
        makeReq("http://localhost:3000/api/vendor/tenants", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_vendor_session=${vCookie}; qr_csrf=${vCsrf}`,
            "x-csrf-token": vCsrf,
          },
          body: JSON.stringify({
            restaurantName: "Suspend Test Cafe",
            slug: "suspend-cafe",
            sheetId: "local",
            ownerEmail: "s@c.com",
          }),
        }),
      );
      expect(createLocal.status).toBe(201);

      const suspRes = await patchVendorTenants(
        makeReq("http://localhost:3000/api/vendor/tenants", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_vendor_session=${vCookie}; qr_csrf=${vCsrf}`,
            "x-csrf-token": vCsrf,
          },
          body: JSON.stringify({ slug: "suspend-cafe", status: "suspended" }),
        }),
      );
      expect(suspRes.status).toBe(200);

      const suspLogin = await postAuthLogin(
        makeReq("http://localhost:3000/api/r/suspend-cafe/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "staff", pin: "1111" }),
        }),
        { params: Promise.resolve({ slug: "suspend-cafe" }) },
      );
      expect(suspLogin.status).toBe(403);

      const suspCoupon = await postValidateCoupon(
        makeReq("http://localhost:3000/api/r/suspend-cafe/coupons/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tableId: "T01",
            sig: "invalid-signature-0123456789abcdef",
            couponCode: "WELCOME20",
            subtotal: 300,
          }),
        }),
        { params: Promise.resolve({ slug: "suspend-cafe" }) },
      );
      expect(suspCoupon.status).toBe(403);

      // #24: PUT /admin/menu rejects negative modifier discounts exceeding base dish price
      const prevMenuDataDir = process.env.DATA_DIR;
      process.env.DATA_DIR = tmpDir;
      const cafeLogin = await postAuthLogin(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "admin", pin: "9999" }),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(cafeLogin.status).toBe(200);
      const aCookie = cafeLogin.cookies.get("qr_access")?.value ?? "";
      const aCsrf = cafeLogin.cookies.get("qr_csrf")?.value ?? "";
      const demoSnap = await getVenueSnapshot(DEMO_SLUG);
      const baseDish = demoSnap!.menu[0]!;

      const invalidMenuRes = await putAdminMenu(
        makeReq(`http://localhost:3000/api/r/${DEMO_SLUG}/admin/menu`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            cookie: `qr_access=${aCookie}; qr_csrf=${aCsrf}`,
            "x-csrf-token": aCsrf,
          },
          body: JSON.stringify([
            {
              ...baseDish,
              price: 100,
              modifiers: [
                {
                  id: "grp-bad",
                  name: "Bad Discount",
                  required: false,
                  maxSelect: 1,
                  options: [{ id: "opt-bad", label: "Too Cheap", delta: -150 }],
                },
              ],
            },
          ]),
        }),
        { params: Promise.resolve({ slug: DEMO_SLUG }) },
      );
      expect(invalidMenuRes.status).toBe(400);
      expect((await invalidMenuRes.json()).error?.code).toBe("VALIDATION_ERROR");

      // #26a: Telegram reply commands (/ack, /prep) preserve remaining inline buttons (Resolve / Mark Ready)
      const prevTgSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
      const prevTgToken = process.env.TELEGRAM_BOT_TOKEN;
      process.env.TELEGRAM_WEBHOOK_SECRET = "tg_reply_keep_secret";
      process.env.TELEGRAM_BOT_TOKEN = "123456:REPLY_KEEP_TOKEN";
      const origFetch = globalThis.fetch;
      const tgEditPayloads: Record<string, unknown>[] = [];
      let nextMsgId = 900;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("api.telegram.org")) {
          const parsed = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
          if (url.includes("/editMessageText")) tgEditPayloads.push(parsed);
          return new Response(JSON.stringify({ ok: true, result: { message_id: nextMsgId++ } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;

      try {
        await saveVenueTabUpdate(
          {
            slug: DEMO_SLUG,
            restaurantName: "Saffron",
            sheetId: "demo-saffron-courtyard",
            plan: "enterprise",
            status: "active",
            saPoolKey: "sa_01",
            ownerEmail: "o@e.com",
            ownerPhone: "",
            createdAt: new Date().toISOString(),
            notes: "",
          },
          { config: { ...demoSnap!.config, telegramEnabled: true, telegramChatId: "-100444555" } },
        );

        const store = getStore();
        await store.setJson(
          `tg:msgs:${DEMO_SLUG}:call:CALL-20261230-3D10`,
          [
            {
              chatId: "-100444555",
              messageId: 901,
              baseText: "Service Request CALL-20261230-3D10\nTable 4\nType: BILL",
              buttons: [
                { action: "ack", text: "Acknowledge", callback_data: "cb:ack-tok" },
                { action: "resolve", text: "Resolve", callback_data: "cb:resolve-tok" },
              ],
            },
          ],
          3600,
        );
        // Reset call status back to open before /ack reply test
        const { updateWaiterCallRecord } = await import("@/lib/sheets/venue-service");
        await updateWaiterCallRecord(
          {
            slug: DEMO_SLUG,
            restaurantName: "Saffron",
            sheetId: "demo-saffron-courtyard",
            plan: "enterprise",
            status: "active",
            saPoolKey: "sa_01",
            ownerEmail: "o@e.com",
            ownerPhone: "",
            createdAt: new Date().toISOString(),
            notes: "",
          },
          "CALL-20261230-3D10",
          (cur) => ({ ...cur, status: "open", handledBy: "", resolvedAt: "" }),
        );

        const ackReply = await postTelegramWebhook(
          makeReq("http://localhost:3000/api/webhooks/telegram", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-telegram-bot-api-secret-token": "tg_reply_keep_secret",
            },
            body: JSON.stringify({
              message: {
                message_id: 950,
                from: { first_name: "WaiterOne" },
                chat: { id: -100444555 },
                text: "/ack",
                reply_to_message: {
                  message_id: 901,
                  text: "Service Request CALL-20261230-3D10\nTable 4\nType: BILL",
                },
              },
            }),
          }),
        );
        expect(ackReply.status).toBe(200);
        expect(tgEditPayloads).toHaveLength(1);
        expect(tgEditPayloads[0]?.reply_markup).toEqual({
          inline_keyboard: [[{ text: "Resolve", callback_data: "cb:resolve-tok" }]],
        });

        // Fallback when neither tg:msgs nor reply_markup exists: omit reply_markup instead of clearing to []
        await updateWaiterCallRecord(
          {
            slug: DEMO_SLUG,
            restaurantName: "Saffron",
            sheetId: "demo-saffron-courtyard",
            plan: "enterprise",
            status: "active",
            saPoolKey: "sa_01",
            ownerEmail: "o@e.com",
            ownerPhone: "",
            createdAt: new Date().toISOString(),
            notes: "",
          },
          "CALL-20261230-3D10",
          (cur) => ({ ...cur, status: "open", handledBy: "", resolvedAt: "" }),
        );
        const untrackedAck = await postTelegramWebhook(
          makeReq("http://localhost:3000/api/webhooks/telegram", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-telegram-bot-api-secret-token": "tg_reply_keep_secret",
            },
            body: JSON.stringify({
              message: {
                message_id: 951,
                from: { first_name: "WaiterTwo" },
                chat: { id: -100444555 },
                text: "/ack",
                reply_to_message: {
                  message_id: 999,
                  text: "Service Request CALL-20261230-3D10\nTable 4\nType: BILL",
                },
              },
            }),
          }),
        );
        expect(untrackedAck.status).toBe(200);
        const untrackedEdit = tgEditPayloads.find((p) => p.message_id === 999);
        expect(untrackedEdit).toBeDefined();
        expect(untrackedEdit).not.toHaveProperty("reply_markup");
        const syncedCopy = tgEditPayloads.filter((p) => p.message_id === 901).at(-1);
        expect(syncedCopy?.reply_markup).toEqual({
          inline_keyboard: [[{ text: "Resolve", callback_data: "cb:resolve-tok" }]],
        });
      } finally {
        globalThis.fetch = origFetch;
        if (prevTgSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevTgSecret;
        else delete process.env.TELEGRAM_WEBHOOK_SECRET;
        if (prevTgToken !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgToken;
        else delete process.env.TELEGRAM_BOT_TOKEN;
        if (prevMenuDataDir !== undefined) process.env.DATA_DIR = prevMenuDataDir;
        else delete process.env.DATA_DIR;
      }
    } finally {
      if (prevDataDir !== undefined) process.env.DATA_DIR = prevDataDir;
      else delete process.env.DATA_DIR;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
