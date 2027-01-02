import type {
  CouponRecord,
  MenuItem,
  MenuModifierGroup,
  OrderItemLine,
  OrderStatus,
  VenueConfig,
} from "./schemas";

const VALID_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  awaiting_payment: ["pending", "cancelled"],
  pending: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["served"],
  served: [],
  cancelled: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from].includes(to);
}

export function toMinor(amount: number): number {
  return Math.round(amount * 100);
}

/** Computes the most negative cumulative modifier adjustment possible for one unit of a dish. */
export function computeMinModifierDeltaMinor(modifiers: MenuModifierGroup[]): number {
  let minDeltaMinor = 0;
  for (const grp of modifiers) {
    const negatives = grp.options
      .map((opt) => toMinor(opt.delta))
      .filter((d) => d < 0)
      .sort((a, b) => a - b)
      .slice(0, Math.max(1, grp.maxSelect));
    for (const d of negatives) minDeltaMinor += d;
  }
  return minDeltaMinor;
}

export function fromMinor(minor: number): number {
  return Math.round(minor) / 100;
}

export function isWithinAvailabilityWindow(windowStr: string, timezone: string, now = new Date()): boolean {
  const trimmed = windowStr.trim();
  if (!trimmed) return true;
  const match = trimmed.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) return true;

  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);

  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
    const min = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    const currentMin = hour * 60 + min;

    if (startMin <= endMin) {
      return currentMin >= startMin && currentMin <= endMin;
    }
    // Overnight window e.g. 22:00-02:00
    return currentMin >= startMin || currentMin <= endMin;
  } catch {
    return true;
  }
}

export interface RequestedOrderItem {
  itemId: string;
  qty: number;
  selectedModifierIds?: string[];
  clientUnitPrice?: number;
  note?: string;
}

export type ComputeOrderResult =
  | {
      ok: true;
      lines: OrderItemLine[];
      itemsSummary: string;
      subtotal: number;
      discountAmount: number;
      couponCode: string;
      tax: number;
      serviceCharge: number;
      total: number;
    }
  | {
      ok: false;
      status: 400 | 409;
      code: "ITEM_UNAVAILABLE" | "PRICE_CHANGED" | "COUPON_INVALID" | "MODIFIER_INVALID";
      message: string;
      details?: unknown;
    };

export function computeOrderPricing(params: {
  itemsInput: RequestedOrderItem[];
  menu: MenuItem[];
  coupons: CouponRecord[];
  couponCode?: string;
  config: VenueConfig;
  enforceClientPriceMatch: boolean;
}): ComputeOrderResult {
  const menuMap = new Map(params.menu.map((m) => [m.itemId, m]));
  const unavailableIds: string[] = [];
  const priceChanges: {
    itemId: string;
    selectedModifierIds: string[];
    name: string;
    expected: number;
    actual: number;
  }[] = [];
  const lines: OrderItemLine[] = [];

  let subtotalMinor = 0;

  for (const input of params.itemsInput) {
    const dish = menuMap.get(input.itemId);
    if (
      !dish ||
      !dish.available ||
      !isWithinAvailabilityWindow(dish.availabilityWindow, params.config.timezone)
    ) {
      unavailableIds.push(input.itemId);
      continue;
    }

    const selectedSet = new Set(input.selectedModifierIds ?? []);
    const chosenModifiers: { id: string; label: string; delta: number }[] = [];
    let modifiersMinor = 0;

    for (const group of dish.modifiers) {
      const pickedInGroup = group.options.filter((opt) => selectedSet.has(opt.id));
      if (group.required && pickedInGroup.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "MODIFIER_INVALID",
          message: `Please select an option for "${group.name}" on ${dish.name}.`,
        };
      }
      if (pickedInGroup.length > group.maxSelect) {
        return {
          ok: false,
          status: 400,
          code: "MODIFIER_INVALID",
          message: `Too many options selected for "${group.name}" on ${dish.name}.`,
        };
      }
      for (const opt of pickedInGroup) {
        chosenModifiers.push({ id: opt.id, label: opt.label, delta: opt.delta });
        modifiersMinor += toMinor(opt.delta);
        selectedSet.delete(opt.id);
      }
    }

    if (selectedSet.size > 0) {
      return {
        ok: false,
        status: 400,
        code: "MODIFIER_INVALID",
        message: `Invalid modifier option on ${dish.name}.`,
      };
    }

    const unitMinor = Math.max(0, toMinor(dish.price) + modifiersMinor);
    if (
      params.enforceClientPriceMatch &&
      typeof input.clientUnitPrice === "number" &&
      toMinor(input.clientUnitPrice) !== unitMinor
    ) {
      priceChanges.push({
        itemId: dish.itemId,
        selectedModifierIds: [...(input.selectedModifierIds ?? [])].sort(),
        name: dish.name,
        expected: input.clientUnitPrice,
        actual: fromMinor(unitMinor),
      });
    }

    const lineMinor = unitMinor * input.qty;
    subtotalMinor += lineMinor;
    lines.push({
      id: dish.itemId,
      name: dish.name,
      qty: input.qty,
      unitPrice: fromMinor(unitMinor),
      modifiers: chosenModifiers,
      note: (input.note ?? "").trim(),
      lineTotal: fromMinor(lineMinor),
    });
  }

  if (unavailableIds.length > 0) {
    return {
      ok: false,
      status: 409,
      code: "ITEM_UNAVAILABLE",
      message: "Some items in your cart are currently unavailable.",
      details: { unavailableIds },
    };
  }

  if (priceChanges.length > 0) {
    return {
      ok: false,
      status: 409,
      code: "PRICE_CHANGED",
      message: "Menu prices updated while browsing. Confirm new prices before placing order.",
      details: { priceChanges },
    };
  }

  let discountMinor = 0;
  const cleanCode = (params.couponCode ?? "").trim().toUpperCase();
  if (cleanCode) {
    const coupon = params.coupons.find((c) => c.code === cleanCode && c.active);
    if (!coupon) {
      return {
        ok: false,
        status: 400,
        code: "COUPON_INVALID",
        message: `Promo code "${cleanCode}" is not valid or inactive.`,
      };
    }
    if (coupon.expiresAt && Date.now() > Date.parse(coupon.expiresAt)) {
      return {
        ok: false,
        status: 400,
        code: "COUPON_INVALID",
        message: `Promo code "${cleanCode}" has expired.`,
      };
    }
    if (subtotalMinor < toMinor(coupon.minOrderAmount)) {
      return {
        ok: false,
        status: 400,
        code: "COUPON_INVALID",
        message: `Minimum order of ${params.config.currencySymbol}${coupon.minOrderAmount} required for "${cleanCode}".`,
      };
    }

    if (coupon.discountType === "flat") {
      discountMinor = Math.min(subtotalMinor, toMinor(coupon.discountValue));
    } else {
      discountMinor = Math.round((subtotalMinor * coupon.discountValue) / 100);
      if (coupon.maxDiscount > 0) {
        discountMinor = Math.min(discountMinor, toMinor(coupon.maxDiscount));
      }
      discountMinor = Math.min(subtotalMinor, discountMinor);
    }
  }

  const taxableMinor = Math.max(0, subtotalMinor - discountMinor);
  const taxMinor = Math.round((taxableMinor * params.config.taxPercent) / 100);
  const serviceMinor = Math.round((taxableMinor * params.config.serviceChargePercent) / 100);
  const totalMinor = taxableMinor + taxMinor + serviceMinor;

  const itemsSummary = lines
    .map((l) => {
      const modStr =
        l.modifiers.length > 0 ? ` [${l.modifiers.map((m) => m.label).join(", ")}]` : "";
      const noteStr = l.note ? ` (${l.note})` : "";
      return `${l.qty}x ${l.name}${modStr}${noteStr}`;
    })
    .join(", ");

  return {
    ok: true,
    lines,
    itemsSummary,
    subtotal: fromMinor(subtotalMinor),
    discountAmount: fromMinor(discountMinor),
    couponCode: cleanCode,
    tax: fromMinor(taxMinor),
    serviceCharge: fromMinor(serviceMinor),
    total: fromMinor(totalMinor),
  };
}
