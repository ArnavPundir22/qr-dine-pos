import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { getPublicOrigin } from "@/lib/http";
import { createDemoConfig, createDemoCoupons, createDemoMenu } from "@/lib/demo/seed";
import { resolveCategoryVisual } from "@/lib/domain/category-visuals";
import { getContrastForeground } from "@/lib/domain/contrast";
import { canTransitionOrderStatus, computeOrderPricing, isWithinAvailabilityWindow } from "@/lib/domain/pricing";
import { MemoryStore } from "@/lib/runtime/memory-store";
import { pingKeepaliveUrl, resolveKeepaliveConfig } from "@/lib/runtime/keepalive";
import { decryptSecret, encryptSecret, hashPin, verifyPin } from "@/lib/security/crypto";
import { signTableQr, signTrackerToken, verifyTableQr, verifyTrackerToken } from "@/lib/security/qr-hmac";
import { detectImageMagicBytes, uploadValidatedImage } from "@/lib/security/upload";
import { verifyRazorpayWebhookSignature } from "@/lib/payments/razorpay";
import { verifyStripeWebhookSignature } from "@/lib/payments/stripe";
import { readLocalTenants, writeLocalTenants } from "@/lib/sheets/local-store";
import { formatLocalDate, parseConfigRows, parseMenuRows, sanitizeForSheet } from "@/lib/sheets/parser";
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
});
