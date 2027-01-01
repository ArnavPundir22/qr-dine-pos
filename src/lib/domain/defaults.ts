import type {
  CouponRecord,
  MenuItem,
  TableRecord,
  TenantRecord,
  VenueConfig,
  VenueSnapshot,
} from "@/lib/domain/schemas";
import { hashPin, randomHex } from "@/lib/security/crypto";

export interface OnboardingSeedOptions {
  restaurantName?: string;
  tagline?: string;
  currencySymbol?: string;
  currencyCode?: string;
  timezone?: string;
  taxPercent?: number;
  serviceChargePercent?: number;
  adminPin?: string;
  staffPin?: string;
  kitchenPin?: string;
  tableCount?: number;
  roomCount?: number;
  includeSampleMenu?: boolean;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
  AED: "AED ",
  SGD: "S$",
  AUD: "A$",
};

export function currencySymbolForCode(code: string): string {
  return CURRENCY_SYMBOLS[code.toUpperCase()] || "$";
}

export function buildInitialTables(tableCount = 6, roomCount = 0): TableRecord[] {
  const safeTables = Math.max(1, Math.min(100, Math.floor(tableCount)));
  const safeRooms = Math.max(0, Math.min(200, Math.floor(roomCount)));
  const rows: TableRecord[] = [];

  for (let i = 1; i <= safeTables; i++) {
    const id = `T${String(i).padStart(2, "0")}`;
    rows.push({
      tableId: id,
      label: `Table ${i}`,
      zone: "Main Dining",
      type: "table",
      active: true,
      qrVersion: 1,
    });
  }

  for (let i = 1; i <= safeRooms; i++) {
    const num = 100 + i;
    rows.push({
      tableId: `R${num}`,
      label: `Room ${num}`,
      zone: "Guest Floor",
      type: "room",
      active: true,
      qrVersion: 1,
    });
  }

  return rows;
}

export function buildStarterMenu(includeSamples: boolean): MenuItem[] {
  if (!includeSamples) return [];
  return [
    {
      itemId: "ITM-001",
      category: "Starters",
      name: "House Soup of the Day",
      description: "Fresh seasonal preparation served warm with crisp sourdough toast.",
      price: 180,
      dietType: "veg",
      imageUrl: "",
      available: true,
      prepTimeMins: 10,
      sortOrder: 10,
      modifiers: [],
      availabilityWindow: "",
      translations: {},
    },
    {
      itemId: "ITM-002",
      category: "Mains",
      name: "Signature Grain & Herb Bowl",
      description: "Slow-roasted vegetables, herb emulsion, and toasted seeds.",
      price: 320,
      dietType: "vegan",
      imageUrl: "",
      available: true,
      prepTimeMins: 16,
      sortOrder: 20,
      modifiers: [
        {
          id: "portion",
          name: "Size",
          required: true,
          maxSelect: 1,
          options: [
            { id: "regular", label: "Regular", delta: 0 },
            { id: "large", label: "Large", delta: 90 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {},
    },
    {
      itemId: "ITM-003",
      category: "Beverages",
      name: "Fresh Lime Sparkler",
      description: "Hand-pressed lime, chilled sparkling water, and mint leaf.",
      price: 110,
      dietType: "vegan",
      imageUrl: "",
      available: true,
      prepTimeMins: 5,
      sortOrder: 30,
      modifiers: [],
      availabilityWindow: "",
      translations: {},
    },
  ];
}

export function createInitialVenueSnapshot(
  tenant: TenantRecord,
  options: OnboardingSeedOptions = {},
): VenueSnapshot {
  const currencyCode = (options.currencyCode || "INR").toUpperCase();
  const currencySymbol = options.currencySymbol || currencySymbolForCode(currencyCode);
  const config: VenueConfig = {
    schemaVersion: "001",
    restaurantName: options.restaurantName || tenant.restaurantName,
    tagline: options.tagline || "Fresh kitchen & table service",
    logoUrl: "",
    brandColor: "#D97706",
    gstNumber: "",
    defaultLocale: "en",
    supportedLocales: ["en"],
    timezone: options.timezone || "Asia/Kolkata",
    currencySymbol,
    currencyCode,
    taxPercent: options.taxPercent ?? 5,
    serviceChargePercent: options.serviceChargePercent ?? 0,
    isOpen: true,
    openingHours: {
      mon: "08:00-23:00",
      tue: "08:00-23:00",
      wed: "08:00-23:00",
      thu: "08:00-23:00",
      fri: "08:00-23:30",
      sat: "08:00-23:30",
      sun: "08:00-23:00",
    },
    roomServiceEnabled: (options.roomCount ?? 0) > 0,
    groupTableView: false,
    waiterCooldownSec: 60,
    autoPrintKot: false,
    staffPinHash: hashPin(options.staffPin || "1111"),
    kitchenPinHash: hashPin(options.kitchenPin || "2222"),
    adminPinHash: hashPin(options.adminPin || "9999"),
    printAgentTokenHash: "",
    qrSecret: randomHex(24),
    paymentMode: "counter_only",
    payBeforeKitchen: false,
    paymentProvider: "none",
    paymentKeyId: "",
    paymentSecretEnc: "",
    paymentWebhookSecretEnc: "",
    upiVpa: "",
    upiQrUrl: "",
    telegramChatId: "",
    telegramKitchenChatId: "",
    telegramWaiterChatId: "",
    telegramEnabled: false,
  };

  const coupons: CouponRecord[] = [];
  return {
    config,
    tables: buildInitialTables(options.tableCount ?? 6, options.roomCount ?? 0),
    menu: buildStarterMenu(Boolean(options.includeSampleMenu)),
    coupons,
    warnings: [],
    loadedAt: new Date().toISOString(),
  };
}
