import { normalizeHexColor } from "@/lib/domain/contrast";
import type {
  CouponRecord,
  DietType,
  DirtyRowWarning,
  MenuItem,
  MenuModifierGroup,
  MenuTranslation,
  OrderItemLine,
  OrderRecord,
  OrderStatus,
  PaymentMethod,
  PaymentMode,
  PaymentProvider,
  PaymentStatus,
  TableRecord,
  TableType,
  TenantRecord,
  VenueConfig,
  WaiterCallRecord,
  WaiterCallStatus,
  WaiterRequestType,
} from "@/lib/domain/schemas";

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

export function sanitizeForSheet(value: string): string {
  const cleaned = value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").trim();
  if (!cleaned) return "";
  return FORMULA_TRIGGER_RE.test(cleaned) ? `'${cleaned}` : cleaned;
}

export function stripSheetPrefix(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

export function formatLocalDate(isoTimestamp: string, timezone = "Asia/Kolkata"): string {
  try {
    const date = new Date(isoTimestamp);
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return isoTimestamp.slice(0, 10);
  }
}

export function parseBool(raw: unknown, fallback = false): boolean {
  if (typeof raw === "boolean") return raw;
  const norm = String(raw ?? "").trim().toLowerCase();
  if (norm === "true" || norm === "yes" || norm === "1") return true;
  if (norm === "false" || norm === "no" || norm === "0") return false;
  return fallback;
}

export function parseCleanNumber(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  const cleaned = String(raw ?? "").replace(/[₹$€£,\s]/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function isRowBlank(row: unknown[] | undefined): boolean {
  return !row || row.every((cell) => String(cell ?? "").trim() === "");
}

function safeStr(row: unknown[], idx: number): string {
  return String(row[idx] ?? "").trim();
}

export function parseTenantsSheet(rows: unknown[][]): TenantRecord[] {
  const result: TenantRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const slug = safeStr(row, 0).toLowerCase();
    const sheetId = safeStr(row, 2);
    if (!slug || !sheetId) continue;
    const planRaw = safeStr(row, 3).toLowerCase();
    const statusRaw = safeStr(row, 4).toLowerCase();
    result.push({
      slug,
      restaurantName: safeStr(row, 1) || slug,
      sheetId,
      plan: planRaw === "growth" || planRaw === "enterprise" ? planRaw : "starter",
      status: statusRaw === "suspended" || statusRaw === "archived" ? statusRaw : "active",
      saPoolKey: safeStr(row, 5) || "sa_01",
      ownerEmail: safeStr(row, 6),
      ownerPhone: safeStr(row, 7),
      createdAt: safeStr(row, 8) || new Date().toISOString(),
      notes: safeStr(row, 9),
    });
  }
  return result;
}

export function parseConfigRows(rows: unknown[][]): VenueConfig {
  const map = new Map<string, string>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const key = safeStr(row, 0).toLowerCase();
    if (!key || key === "key") continue;
    map.set(key, safeStr(row, 1));
  }

  let openingHours: Record<string, string> = {};
  try {
    const rawHours = map.get("opening_hours_json");
    if (rawHours) openingHours = JSON.parse(rawHours) as Record<string, string>;
  } catch {
    openingHours = {};
  }

  const payMode = map.get("payment_mode") as PaymentMode;
  const payProvider = map.get("payment_provider") as PaymentProvider;

  return {
    schemaVersion: map.get("schema_version") || "001",
    restaurantName: map.get("restaurant_name") || "Restaurant",
    tagline: map.get("tagline") || "",
    logoUrl: map.get("logo_url") || "",
    brandColor: normalizeHexColor(map.get("brand_color")),
    gstNumber: map.get("gst_number") || "",
    defaultLocale: map.get("default_locale") || "en",
    supportedLocales: (map.get("supported_locales") || "en")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    timezone: map.get("timezone") || "Asia/Kolkata",
    currencySymbol: map.get("currency_symbol") || "₹",
    currencyCode: map.get("currency_code") || "INR",
    taxPercent: Math.max(0, Math.min(40, parseCleanNumber(map.get("tax_percent")) || 0)),
    serviceChargePercent: Math.max(
      0,
      Math.min(25, parseCleanNumber(map.get("service_charge_percent")) || 0),
    ),
    isOpen: parseBool(map.get("is_open"), true),
    openingHours,
    roomServiceEnabled: parseBool(map.get("room_service_enabled"), true),
    groupTableView: parseBool(map.get("group_table_view"), false),
    waiterCooldownSec: Math.max(
      10,
      Math.min(600, parseCleanNumber(map.get("waiter_cooldown_sec")) || 60),
    ),
    autoPrintKot: parseBool(map.get("auto_print_kot"), false),
    staffPinHash: map.get("staff_pin_hash") || "",
    kitchenPinHash: map.get("kitchen_pin_hash") || "",
    adminPinHash: map.get("admin_pin_hash") || "",
    printAgentTokenHash: map.get("print_agent_token_hash") || "",
    qrSecret: map.get("qr_secret") || "",
    paymentMode:
      payMode === "online_only" || payMode === "both" ? payMode : "counter_only",
    payBeforeKitchen: parseBool(map.get("pay_before_kitchen"), false),
    paymentProvider:
      payProvider === "razorpay" || payProvider === "stripe" || payProvider === "upi_static"
        ? payProvider
        : "none",
    paymentKeyId: map.get("payment_key_id") || "",
    paymentSecretEnc: map.get("payment_secret_enc") || "",
    paymentWebhookSecretEnc: map.get("payment_webhook_secret_enc") || "",
    upiVpa: map.get("upi_vpa") || "",
    upiQrUrl: map.get("upi_qr_url") || "",
    telegramChatId: map.get("telegram_chat_id") || "",
    telegramKitchenChatId: map.get("telegram_kitchen_chat_id") || "",
    telegramWaiterChatId: map.get("telegram_waiter_chat_id") || "",
    telegramEnabled: parseBool(map.get("telegram_enabled"), false),
  };
}

export function parseTablesRows(
  rows: unknown[][],
  warnings: DirtyRowWarning[],
): TableRecord[] {
  const tables: TableRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const tableId = safeStr(row, 0);
    const label = safeStr(row, 1);
    if (!tableId || !label) {
      warnings.push({ tab: "Tables", row: i + 1, message: "Missing table_id or label; skipped" });
      continue;
    }
    const rawType = safeStr(row, 3).toLowerCase();
    const type: TableType = rawType === "room" ? "room" : "table";
    const qrVersion = Math.max(1, Math.floor(parseCleanNumber(row[5]) || 1));
    tables.push({
      tableId,
      label,
      zone: safeStr(row, 2) || "Main",
      type,
      active: parseBool(row[4], true),
      qrVersion,
    });
  }
  return tables;
}

export function parseMenuRows(rows: unknown[][], warnings: DirtyRowWarning[]): MenuItem[] {
  const items: MenuItem[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const itemId = safeStr(row, 0);
    const name = safeStr(row, 2);
    if (!itemId || !name) {
      warnings.push({ tab: "Menu", row: i + 1, message: "Missing item_id or name; skipped" });
      continue;
    }
    const price = parseCleanNumber(row[4]);
    if (Number.isNaN(price) || price < 0) {
      warnings.push({
        tab: "Menu",
        row: i + 1,
        message: `Dish "${name}" has invalid price "${safeStr(row, 4)}"; skipped`,
      });
      continue;
    }

    let modifiers: MenuModifierGroup[] = [];
    const rawMods = safeStr(row, 10);
    if (rawMods) {
      try {
        const parsed = JSON.parse(rawMods);
        if (Array.isArray(parsed)) modifiers = parsed as MenuModifierGroup[];
      } catch {
        warnings.push({
          tab: "Menu",
          row: i + 1,
          message: `Dish "${name}" has malformed modifiers_json; dish marked unavailable`,
        });
        continue;
      }
    }

    let translations: Record<string, MenuTranslation> = {};
    const rawTrans = safeStr(row, 12);
    if (rawTrans) {
      try {
        translations = JSON.parse(rawTrans) as Record<string, MenuTranslation>;
      } catch {
        warnings.push({
          tab: "Menu",
          row: i + 1,
          message: `Dish "${name}" has malformed translations_json; ignored`,
        });
      }
    }

    const dietRaw = safeStr(row, 5).toLowerCase() as DietType;
    const dietType: DietType = ["veg", "non-veg", "egg", "vegan", "none"].includes(dietRaw)
      ? dietRaw
      : "none";

    const imageUrl = safeStr(row, 6);
    const safeImageUrl =
      imageUrl.startsWith("https://") || imageUrl.startsWith("/") ? imageUrl : "";

    items.push({
      itemId,
      category: safeStr(row, 1) || "Menu",
      name,
      description: safeStr(row, 3),
      price: Math.round(price * 100) / 100,
      dietType,
      imageUrl: safeImageUrl,
      available: parseBool(row[7], true),
      prepTimeMins: Math.max(1, Math.floor(parseCleanNumber(row[8]) || 15)),
      sortOrder: Math.floor(parseCleanNumber(row[9]) || i * 10),
      modifiers,
      availabilityWindow: safeStr(row, 11),
      translations,
    });
  }

  return items.sort((a, b) => a.sortOrder - b.sortOrder);
}

export function parseCouponsRows(
  rows: unknown[][],
  warnings: DirtyRowWarning[],
): CouponRecord[] {
  const coupons: CouponRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const code = safeStr(row, 0).toUpperCase();
    const val = parseCleanNumber(row[2]);
    if (!code || Number.isNaN(val) || val <= 0) {
      warnings.push({ tab: "Coupons", row: i + 1, message: "Invalid coupon code or value; skipped" });
      continue;
    }
    const dtype = safeStr(row, 1).toLowerCase() === "flat" ? "flat" : "percent";
    coupons.push({
      code,
      discountType: dtype,
      discountValue: val,
      minOrderAmount: Math.max(0, parseCleanNumber(row[3]) || 0),
      maxDiscount: Math.max(0, parseCleanNumber(row[4]) || 0),
      expiresAt: safeStr(row, 5),
      active: parseBool(row[6], true),
    });
  }
  return coupons;
}

export function parseOrdersRows(rows: unknown[][]): OrderRecord[] {
  const orders: OrderRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const orderId = safeStr(row, 0);
    if (!orderId) continue;

    let items: OrderItemLine[] = [];
    try {
      items = JSON.parse(safeStr(row, 7) || "[]") as OrderItemLine[];
    } catch {
      items = [];
    }

    orders.push({
      orderId,
      createdAt: safeStr(row, 1),
      localDate: safeStr(row, 2),
      tableId: safeStr(row, 3),
      tableLabel: stripSheetPrefix(safeStr(row, 4)),
      customerName: stripSheetPrefix(safeStr(row, 5)),
      customerPhone: stripSheetPrefix(safeStr(row, 6)),
      items,
      itemsSummary: stripSheetPrefix(safeStr(row, 8)),
      subtotal: parseCleanNumber(row[9]) || 0,
      discountAmount: parseCleanNumber(row[10]) || 0,
      couponCode: stripSheetPrefix(safeStr(row, 11)),
      tax: parseCleanNumber(row[12]) || 0,
      serviceCharge: parseCleanNumber(row[13]) || 0,
      total: parseCleanNumber(row[14]) || 0,
      orderNote: stripSheetPrefix(safeStr(row, 15)),
      status: (safeStr(row, 16) || "pending") as OrderStatus,
      paymentStatus: (safeStr(row, 17) || "unpaid") as PaymentStatus,
      paymentMethod: (safeStr(row, 18) || "counter") as PaymentMethod,
      paymentTxnId: stripSheetPrefix(safeStr(row, 19)),
      updatedAt: safeStr(row, 20),
      kotPrinted: parseBool(row[21], false),
      idempotencyKey: safeStr(row, 22),
      rowNumber: i + 1,
    });
  }
  return orders;
}

export function parseWaiterCallsRows(rows: unknown[][]): WaiterCallRecord[] {
  const calls: WaiterCallRecord[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || isRowBlank(row)) continue;
    const callId = safeStr(row, 0);
    if (!callId) continue;
    calls.push({
      callId,
      createdAt: safeStr(row, 1),
      tableId: safeStr(row, 2),
      tableLabel: safeStr(row, 3),
      requestType: (safeStr(row, 4) || "waiter") as WaiterRequestType,
      note: stripSheetPrefix(safeStr(row, 5)),
      status: (safeStr(row, 6) || "open") as WaiterCallStatus,
      handledBy: stripSheetPrefix(safeStr(row, 7)),
      resolvedAt: safeStr(row, 8),
      rowNumber: i + 1,
    });
  }
  return calls;
}

export function parseFeedbackOrderIds(rows: unknown[][]): string[] {
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const val = safeStr(rows[i] ?? [], 0);
    if (val && val.toLowerCase() !== "order_id") ids.push(val);
  }
  return ids;
}
