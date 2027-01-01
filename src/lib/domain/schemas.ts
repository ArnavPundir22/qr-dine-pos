import { z } from "zod";

export const OrderStatusEnum = z.enum([
  "awaiting_payment",
  "pending",
  "preparing",
  "ready",
  "served",
  "cancelled",
]);
export type OrderStatus = z.infer<typeof OrderStatusEnum>;

export const PaymentStatusEnum = z.enum(["unpaid", "paid", "refunded"]);
export type PaymentStatus = z.infer<typeof PaymentStatusEnum>;

export const PaymentMethodEnum = z.enum([
  "counter",
  "cash",
  "card_pos",
  "razorpay",
  "stripe",
  "upi",
]);
export type PaymentMethod = z.infer<typeof PaymentMethodEnum>;

export const DietTypeEnum = z.enum(["veg", "non-veg", "egg", "vegan", "none"]);
export type DietType = z.infer<typeof DietTypeEnum>;

export const TableTypeEnum = z.enum(["table", "room"]);
export type TableType = z.infer<typeof TableTypeEnum>;

export const WaiterRequestTypeEnum = z.enum(["waiter", "water", "bill", "clean", "other"]);
export type WaiterRequestType = z.infer<typeof WaiterRequestTypeEnum>;

export const WaiterCallStatusEnum = z.enum(["open", "acknowledged", "resolved"]);
export type WaiterCallStatus = z.infer<typeof WaiterCallStatusEnum>;

export const StaffRoleEnum = z.enum(["staff", "kitchen", "admin"]);
export type StaffRole = z.infer<typeof StaffRoleEnum>;

export const PaymentModeEnum = z.enum(["counter_only", "online_only", "both"]);
export type PaymentMode = z.infer<typeof PaymentModeEnum>;

export const PaymentProviderEnum = z.enum(["none", "razorpay", "stripe", "upi_static"]);
export type PaymentProvider = z.infer<typeof PaymentProviderEnum>;

export interface TenantRecord {
  slug: string;
  restaurantName: string;
  sheetId: string;
  plan: "starter" | "growth" | "enterprise";
  status: "active" | "suspended" | "archived";
  saPoolKey: string;
  ownerEmail: string;
  ownerPhone: string;
  createdAt: string;
  notes: string;
}

export interface MenuModifierOption {
  id: string;
  label: string;
  delta: number;
}

export interface MenuModifierGroup {
  id: string;
  name: string;
  required: boolean;
  maxSelect: number;
  options: MenuModifierOption[];
}

export interface MenuTranslation {
  name?: string;
  category?: string;
  description?: string;
}

export interface MenuItem {
  itemId: string;
  category: string;
  name: string;
  description: string;
  price: number;
  dietType: DietType;
  imageUrl: string;
  available: boolean;
  prepTimeMins: number;
  sortOrder: number;
  modifiers: MenuModifierGroup[];
  availabilityWindow: string;
  translations: Record<string, MenuTranslation>;
}

export interface TableRecord {
  tableId: string;
  label: string;
  zone: string;
  type: TableType;
  active: boolean;
  qrVersion: number;
}

export interface CouponRecord {
  code: string;
  discountType: "percent" | "flat";
  discountValue: number;
  minOrderAmount: number;
  maxDiscount: number;
  expiresAt: string;
  active: boolean;
}

export interface VenueConfig {
  schemaVersion: string;
  restaurantName: string;
  tagline: string;
  logoUrl: string;
  brandColor: string;
  gstNumber: string;
  defaultLocale: string;
  supportedLocales: string[];
  timezone: string;
  currencySymbol: string;
  currencyCode: string;
  taxPercent: number;
  serviceChargePercent: number;
  isOpen: boolean;
  openingHours: Record<string, string>;
  roomServiceEnabled: boolean;
  groupTableView: boolean;
  waiterCooldownSec: number;
  autoPrintKot: boolean;
  staffPinHash: string;
  kitchenPinHash: string;
  adminPinHash: string;
  printAgentTokenHash: string;
  qrSecret: string;
  paymentMode: PaymentMode;
  payBeforeKitchen: boolean;
  paymentProvider: PaymentProvider;
  paymentKeyId: string;
  paymentSecretEnc: string;
  paymentWebhookSecretEnc: string;
  upiVpa: string;
  upiQrUrl: string;
  telegramChatId: string;
  telegramKitchenChatId: string;
  telegramWaiterChatId: string;
  telegramEnabled: boolean;
}

export interface OrderItemLine {
  id: string;
  name: string;
  qty: number;
  unitPrice: number;
  modifiers: { id: string; label: string; delta: number }[];
  note: string;
  lineTotal: number;
}

export interface OrderRecord {
  orderId: string;
  createdAt: string;
  localDate: string;
  tableId: string;
  tableLabel: string;
  customerName: string;
  customerPhone: string;
  items: OrderItemLine[];
  itemsSummary: string;
  subtotal: number;
  discountAmount: number;
  couponCode: string;
  tax: number;
  serviceCharge: number;
  total: number;
  orderNote: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  paymentTxnId: string;
  updatedAt: string;
  kotPrinted: boolean;
  idempotencyKey: string;
  syncPending?: boolean;
  rowNumber?: number;
}

export interface WaiterCallRecord {
  callId: string;
  createdAt: string;
  tableId: string;
  tableLabel: string;
  requestType: WaiterRequestType;
  note: string;
  status: WaiterCallStatus;
  handledBy: string;
  resolvedAt: string;
  syncPending?: boolean;
  rowNumber?: number;
}

export interface FeedbackRecord {
  feedbackId: string;
  createdAt: string;
  orderId: string;
  tableId: string;
  rating: number;
  comment: string;
}

export interface DirtyRowWarning {
  tab: string;
  row: number;
  message: string;
}

export interface VenueSnapshot {
  config: VenueConfig;
  tables: TableRecord[];
  menu: MenuItem[];
  coupons: CouponRecord[];
  warnings: DirtyRowWarning[];
  loadedAt: string;
  fromFallbackSnapshot?: boolean;
}

export const OrderCreateSchema = z.object({
  tableId: z.string().trim().min(1).max(16),
  sig: z.string().trim().min(16).max(128),
  customerName: z.string().trim().min(2, "Customer name is required").max(60),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s()]{7,20}$/, "Valid mobile number is required"),
  orderNote: z.string().trim().max(200).optional().default(""),
  couponCode: z.string().trim().max(32).optional().default(""),
  paymentPreference: z.enum(["counter", "online"]).default("counter"),
  upiRef: z.string().trim().max(40).optional().default(""),
  upiPaidConfirmed: z.boolean().optional().default(false),
  items: z
    .array(
      z.object({
        itemId: z.string().trim().min(1).max(32),
        qty: z.number().int().min(1).max(50),
        selectedModifierIds: z.array(z.string().trim().min(1).max(32)).max(20).optional().default([]),
        clientUnitPrice: z.number().nonnegative().finite(),
        note: z.string().trim().max(100).optional().default(""),
      }),
    )
    .min(1)
    .max(50),
});

export const WaiterCallCreateSchema = z.object({
  tableId: z.string().trim().min(1).max(16),
  sig: z.string().trim().min(16).max(128),
  requestType: WaiterRequestTypeEnum,
  note: z.string().trim().max(120).optional().default(""),
});

export const FeedbackCreateSchema = z.object({
  orderId: z.string().trim().min(4).max(32),
  trackerToken: z.string().trim().min(16).max(128),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(300).optional().default(""),
});

export const PaymentIntentCreateSchema = z.object({
  orderId: z.string().trim().min(4).max(32),
  trackerToken: z.string().trim().min(16).max(128),
  provider: z.enum(["razorpay", "stripe", "upi_static"]),
  returnUrl: z.string().url().max(500).optional(),
});

export const StaffLoginSchema = z.object({
  role: StaffRoleEnum,
  pin: z.string().trim().min(4).max(16),
});

export const VendorLoginSchema = z.object({
  secret: z.string().min(4).max(200),
});

export const ResetPinSchema = z.object({
  token: z.string().trim().min(16).max(128),
  role: StaffRoleEnum.default("admin"),
  newPin: z.string().trim().regex(/^[0-9]{4,8}$/, "PIN must be 4 to 8 digits"),
});

export const OrderPatchSchema = z.object({
  status: OrderStatusEnum.optional(),
  paymentStatus: PaymentStatusEnum.optional(),
  paymentMethod: PaymentMethodEnum.optional(),
  kotPrinted: z.boolean().optional(),
});

export const WaiterCallPatchSchema = z.object({
  status: z.enum(["acknowledged", "resolved"]),
  handledBy: z.string().trim().min(1).max(40).optional().default("Staff"),
});

export const StaffManualOrderSchema = z.object({
  tableId: z.string().trim().min(1).max(16),
  customerName: z.string().trim().max(60).optional().default(""),
  orderNote: z.string().trim().max(200).optional().default(""),
  couponCode: z.string().trim().max(32).optional().default(""),
  items: z
    .array(
      z.object({
        itemId: z.string().trim().min(1).max(32),
        qty: z.number().int().min(1).max(50),
        selectedModifierIds: z.array(z.string().trim().min(1).max(32)).max(20).optional().default([]),
        note: z.string().trim().max(100).optional().default(""),
      }),
    )
    .min(1)
    .max(50),
});

export const TenantCreateSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,32}$/),
  restaurantName: z.string().trim().min(2).max(80),
  sheetId: z
    .string()
    .trim()
    .refine(
      (v) => v === "local" || (v.length >= 10 && v.length <= 128),
      "Enter a Google Sheet ID or choose local server storage.",
    ),
  plan: z.enum(["starter", "growth", "enterprise"]).default("starter"),
  saPoolKey: z.string().trim().min(2).max(32).default("sa_01"),
  ownerEmail: z.string().email(),
  ownerPhone: z.string().trim().max(24).optional().default(""),
  notes: z.string().trim().max(200).optional().default(""),
  currencyCode: z.string().trim().min(3).max(4).optional().default("INR"),
  currencySymbol: z.string().trim().min(1).max(6).optional(),
  timezone: z.string().trim().min(3).max(64).optional().default("Asia/Kolkata"),
  taxPercent: z.number().min(0).max(40).optional().default(5),
  adminPin: z.string().trim().regex(/^[0-9]{4,8}$/, "PIN must be 4-8 digits").optional(),
  staffPin: z.string().trim().regex(/^[0-9]{4,8}$/, "PIN must be 4-8 digits").optional(),
  kitchenPin: z.string().trim().regex(/^[0-9]{4,8}$/, "PIN must be 4-8 digits").optional(),
  tableCount: z.number().int().min(1).max(100).optional().default(6),
  roomCount: z.number().int().min(0).max(200).optional().default(0),
  includeSampleMenu: z.boolean().optional().default(false),
});

export const TenantPatchSchema = z.object({
  slug: z.string().trim().toLowerCase().min(2).max(32),
  status: z.enum(["active", "suspended", "archived"]).optional(),
  plan: z.enum(["starter", "growth", "enterprise"]).optional(),
  saPoolKey: z.string().trim().min(2).max(32).optional(),
  sheetId: z
    .string()
    .trim()
    .refine(
      (v) => v === "local" || (v.length >= 10 && v.length <= 128),
      "Enter a Google Sheet ID or use local storage.",
    )
    .optional(),
});
