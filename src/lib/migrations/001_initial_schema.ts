import type { sheets_v4 } from "googleapis";
import { createInitialVenueSnapshot, type OnboardingSeedOptions } from "@/lib/domain/defaults";
import type { TenantRecord } from "@/lib/domain/schemas";
import { sanitizeForSheet } from "@/lib/sheets/parser";
import { applyVenueSheetDropdowns } from "@/lib/sheets/dropdowns";
import { withBackoff } from "@/lib/sheets/pool";

export interface Migration {
  version: string;
  description: string;
  up: (params: {
    sheets: sheets_v4.Sheets;
    spreadsheetId: string;
    slug: string;
    timezone: string;
    tenant?: TenantRecord;
    seed?: OnboardingSeedOptions;
  }) => Promise<void>;
}

const TAB_HEADERS: Record<string, string[]> = {
  Config: ["key", "value", "description"],
  Tables: ["table_id", "label", "zone", "type", "active", "qr_version"],
  Menu: [
    "item_id",
    "category",
    "name",
    "description",
    "price",
    "diet_type",
    "image_url",
    "available",
    "prep_time_mins",
    "sort_order",
    "modifiers_json",
    "availability_window",
    "translations_json",
  ],
  Coupons: [
    "code",
    "discount_type",
    "discount_value",
    "min_order_amount",
    "max_discount",
    "expires_at",
    "active",
  ],
  Orders: [
    "order_id",
    "created_at",
    "local_date",
    "table_id",
    "table_label",
    "customer_name",
    "customer_phone",
    "items_json",
    "items_summary",
    "subtotal",
    "discount_amount",
    "coupon_code",
    "tax",
    "service_charge",
    "total",
    "order_note",
    "status",
    "payment_status",
    "payment_method",
    "payment_txn_id",
    "updated_at",
    "kot_printed",
    "idempotency_key",
  ],
  Waiter_Calls: [
    "call_id",
    "created_at",
    "table_id",
    "table_label",
    "request_type",
    "note",
    "status",
    "handled_by",
    "resolved_at",
  ],
  Feedback: ["feedback_id", "created_at", "order_id", "table_id", "rating", "comment"],
  Daily_Summary: ["metric", "value"],
};

export const migration001InitialSchema: Migration = {
  version: "001",
  description: "Ensure all 8 client tabs, headers, Daily_Summary formulas, and spreadsheet timezone",
  async up({ sheets, spreadsheetId, slug, timezone, tenant, seed }) {
    const meta = await withBackoff(
      () => sheets.spreadsheets.get({ spreadsheetId, fields: "properties,sheets.properties" }),
      { operation: "mig001Meta", slug },
    );

    const existingTabs = new Set(
      meta.data.sheets?.map((s) => s.properties?.title).filter(Boolean) as string[],
    );

    const requests: sheets_v4.Schema$Request[] = [];
    if (meta.data.properties?.timeZone !== timezone) {
      requests.push({
        updateSpreadsheetProperties: {
          properties: { timeZone: timezone },
          fields: "timeZone",
        },
      });
    }

    for (const tabName of Object.keys(TAB_HEADERS)) {
      if (!existingTabs.has(tabName)) {
        requests.push({ addSheet: { properties: { title: tabName } } });
      }
    }

    if (requests.length > 0) {
      await withBackoff(
        () => sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } }),
        { operation: "mig001BatchUpdate", slug },
      );
    }

    // Write headers if row 1 is empty
    const headerRanges = Object.keys(TAB_HEADERS).map((t) => `${t}!1:1`);
    const existingHeaders = await withBackoff(
      () => sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: headerRanges }),
      { operation: "mig001CheckHeaders", slug },
    );

    const valueUpdates: sheets_v4.Schema$ValueRange[] = [];
    const tabNames = Object.keys(TAB_HEADERS);
    for (let i = 0; i < tabNames.length; i++) {
      const tab = tabNames[i]!;
      const row1 = existingHeaders.data.valueRanges?.[i]?.values?.[0];
      if (!row1 || row1.length === 0) {
        valueUpdates.push({
          range: `${tab}!A1`,
          values: [TAB_HEADERS[tab]!],
        });
      }
    }

    if (!existingTabs.has("Daily_Summary")) {
      valueUpdates.push({
        range: "Daily_Summary!A2:B6",
        values: [
          [
            "Today Gross Revenue",
            `=SUMIFS(INDIRECT("Orders!O2:O"), INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!Q2:Q"), "<>cancelled", INDIRECT("Orders!Q2:Q"), "<>awaiting_payment")`,
          ],
          [
            "Today Paid Revenue",
            `=SUMIFS(INDIRECT("Orders!O2:O"), INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!R2:R"), "paid")`,
          ],
          [
            "Today Order Count",
            `=COUNTIFS(INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!Q2:Q"), "<>cancelled", INDIRECT("Orders!Q2:Q"), "<>awaiting_payment")`,
          ],
          ["Open Waiter Calls", `=COUNTIF(INDIRECT("Waiter_Calls!G2:G"), "open")`],
          ["Average Guest Rating", `=IFERROR(AVERAGE(INDIRECT("Feedback!E2:E")), 0)`],
        ],
      });
    }

    if (valueUpdates.length > 0) {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.batchUpdate({
            spreadsheetId,
            requestBody: { valueInputOption: "USER_ENTERED", data: valueUpdates },
          }),
        { operation: "mig001WriteHeaders", slug },
      );
    }

    // Seed initial Config / Tables / optional starter Menu when onboarding a fresh blank Sheet
    const seedCheckRes = await withBackoff(
      () =>
        sheets.spreadsheets.values.batchGet({
          spreadsheetId,
          ranges: ["Config!A2:B50", "Tables!A2:F5", "Menu!A2:M5"],
        }),
      { operation: "mig001CheckSeed", slug },
    );

    const seedRanges = seedCheckRes.data.valueRanges ?? [];
    const existingConfigKeys = new Set(
      (seedRanges[0]?.values ?? [])
        .map((r) => String(r?.[0] ?? "").trim().toLowerCase())
        .filter(Boolean),
    );
    const hasTables = (seedRanges[1]?.values?.length ?? 0) > 0;
    const hasMenu = (seedRanges[2]?.values?.length ?? 0) > 0;

    const initialSnap = createInitialVenueSnapshot(
      tenant ?? {
        slug,
        restaurantName: seed?.restaurantName || slug,
        sheetId: spreadsheetId,
        plan: "starter",
        status: "active",
        saPoolKey: "sa_01",
        ownerEmail: "",
        ownerPhone: "",
        createdAt: new Date().toISOString(),
        notes: "",
      },
      { ...seed, timezone },
    );

    const defaultCfgRows: [string, string | number | boolean, string][] = [
      ["restaurant_name", sanitizeForSheet(initialSnap.config.restaurantName), "Venue name"],
      ["tagline", sanitizeForSheet(initialSnap.config.tagline), "Venue subtitle"],
      ["brand_color", initialSnap.config.brandColor, "Primary accent hex"],
      ["default_locale", initialSnap.config.defaultLocale, "Default language"],
      ["supported_locales", initialSnap.config.supportedLocales.join(","), "Supported languages"],
      ["timezone", initialSnap.config.timezone, "IANA timezone"],
      ["currency_symbol", initialSnap.config.currencySymbol, "Currency symbol"],
      ["currency_code", initialSnap.config.currencyCode, "ISO currency code"],
      ["tax_percent", initialSnap.config.taxPercent, "Tax percentage"],
      ["service_charge_percent", initialSnap.config.serviceChargePercent, "Service charge %"],
      ["is_open", initialSnap.config.isOpen, "Accepting orders"],
      ["opening_hours_json", JSON.stringify(initialSnap.config.openingHours), "Opening hours by weekday"],
      ["room_service_enabled", initialSnap.config.roomServiceEnabled, "Enable room service"],
      ["group_table_view", initialSnap.config.groupTableView, "Show table order summary"],
      ["waiter_cooldown_sec", initialSnap.config.waiterCooldownSec, "Waiter call cooldown"],
      ["auto_print_kot", initialSnap.config.autoPrintKot, "Auto emit KOT print event"],
      ["staff_pin_hash", initialSnap.config.staffPinHash, "Waiter PIN hash"],
      ["kitchen_pin_hash", initialSnap.config.kitchenPinHash, "Kitchen PIN hash"],
      ["admin_pin_hash", initialSnap.config.adminPinHash, "Admin PIN hash"],
      ["print_agent_token_hash", initialSnap.config.printAgentTokenHash, "Print agent bearer token hash"],
      ["qr_secret", initialSnap.config.qrSecret, "HMAC secret for table QR URLs"],
      ["payment_mode", initialSnap.config.paymentMode, "counter_only | online_only | both"],
      ["pay_before_kitchen", initialSnap.config.payBeforeKitchen, "Hold unpaid online orders"],
      ["payment_provider", initialSnap.config.paymentProvider, "razorpay | stripe | upi_static | none"],
      ["payment_secret_enc", initialSnap.config.paymentSecretEnc, "AES-256-GCM encrypted gateway API secret"],
      ["payment_webhook_secret_enc", initialSnap.config.paymentWebhookSecretEnc, "AES-256-GCM encrypted webhook signing secret"],
      ["upi_vpa", initialSnap.config.upiVpa, "Merchant UPI VPA"],
      ["upi_qr_url", initialSnap.config.upiQrUrl, "Merchant UPI QR image URL"],
      ["telegram_kitchen_chat_id", initialSnap.config.telegramKitchenChatId, "Optional Kitchen/Chef Telegram group"],
      ["telegram_waiter_chat_id", initialSnap.config.telegramWaiterChatId, "Optional Waiter/Billing Telegram group"],
    ];

    const missingCfg = defaultCfgRows.filter(([k]) => !existingConfigKeys.has(k));
    if (missingCfg.length > 0) {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.append({
            spreadsheetId,
            range: "Config!A:C",
            valueInputOption: "USER_ENTERED",
            requestBody: { values: missingCfg },
          }),
        { operation: "mig001SeedConfig", slug },
      );
    }

    if (!hasTables && initialSnap.tables.length > 0) {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.append({
            spreadsheetId,
            range: "Tables!A:F",
            valueInputOption: "USER_ENTERED",
            requestBody: {
              values: initialSnap.tables.map((t) => [
                t.tableId,
                sanitizeForSheet(t.label),
                sanitizeForSheet(t.zone),
                t.type,
                t.active,
                t.qrVersion,
              ]),
            },
          }),
        { operation: "mig001SeedTables", slug },
      );
    }

    if (!hasMenu && initialSnap.menu.length > 0) {
      await withBackoff(
        () =>
          sheets.spreadsheets.values.append({
            spreadsheetId,
            range: "Menu!A:M",
            valueInputOption: "USER_ENTERED",
            requestBody: {
              values: initialSnap.menu.map((m) => [
                m.itemId,
                sanitizeForSheet(m.category),
                sanitizeForSheet(m.name),
                sanitizeForSheet(m.description),
                m.price,
                m.dietType,
                m.imageUrl,
                m.available,
                m.prepTimeMins,
                m.sortOrder,
                m.modifiers.length > 0 ? JSON.stringify(m.modifiers) : "",
                m.availabilityWindow,
                "",
              ]),
            },
          }),
        { operation: "mig001SeedMenu", slug },
      );
    }

    await applyVenueSheetDropdowns(sheets, spreadsheetId, slug);
  },
};
