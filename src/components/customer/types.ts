import type { DietType, MenuModifierGroup, OrderItemLine, OrderStatus, PaymentMethod, PaymentMode, PaymentProvider, PaymentStatus, TableType } from "@/lib/domain/schemas";

export interface BootstrapVenue {
  slug: string;
  name: string;
  tagline: string;
  logoUrl: string;
  brandColor: string;
  currencySymbol: string;
  currencyCode: string;
  taxPercent: number;
  serviceChargePercent: number;
  isOpen: boolean;
  waiterCooldownSec: number;
  paymentMode: PaymentMode;
  payBeforeKitchen: boolean;
  paymentProvider: PaymentProvider;
  paymentKeyId: string;
  upiVpa: string;
  upiQrUrl: string;
  groupTableView: boolean;
  defaultLocale: string;
  supportedLocales: string[];
  activeLocale: string;
}

export interface BootstrapTable {
  tableId: string;
  label: string;
  zone: string;
  type: TableType;
}

export interface BootstrapMenuItem {
  itemId: string;
  category: string;
  name: string;
  description: string;
  price: number;
  dietType: DietType;
  imageUrl: string;
  available: boolean;
  unavailableReason: string;
  prepTimeMins: number;
  sortOrder: number;
  modifiers: MenuModifierGroup[];
}

export interface BootstrapPayload {
  venue: BootstrapVenue;
  table: BootstrapTable;
  menu: BootstrapMenuItem[];
  couponsCount: number;
}

export interface CartEntry {
  key: string; // itemId + sorted modifier IDs + note
  itemId: string;
  name: string;
  unitPrice: number;
  qty: number;
  selectedModifierIds: string[];
  modifierLabels: string[];
  note: string;
}

export interface SavedOrderRef {
  orderId: string;
  trackerToken: string;
  tableId: string;
  createdAt: string;
}

export interface TrackedOrderDetail {
  orderId: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod;
  tableLabel: string;
  items: OrderItemLine[];
  subtotal: number;
  discountAmount: number;
  couponCode: string;
  tax: number;
  serviceCharge: number;
  total: number;
  createdAt: string;
  updatedAt: string;
}
