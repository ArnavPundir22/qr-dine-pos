import type { OrderRecord, VenueConfig } from "./schemas";

export interface KotTicketPayload {
  orderId: string;
  restaurantName: string;
  gstNumber: string;
  tableLabel: string;
  createdAt: string;
  customerName: string;
  orderNote: string;
  items: OrderRecord["items"];
  subtotal: number;
  discountAmount: number;
  couponCode: string;
  tax: number;
  serviceCharge: number;
  total: number;
  currencySymbol: string;
  paymentStatus: OrderRecord["paymentStatus"];
  paymentMethod: OrderRecord["paymentMethod"];
  escPosBase64: string;
}

export function buildEscPosBuffer(order: OrderRecord, config: VenueConfig): Buffer {
  const lines: string[] = [];
  const sep = "--------------------------------";
  lines.push(config.restaurantName.toUpperCase());
  lines.push(`KITCHEN TICKET  ${order.orderId}`);
  lines.push(`${order.tableLabel}`);
  lines.push(`TIME: ${order.createdAt.slice(11, 16)} UTC (${order.localDate})`);
  if (order.customerName) lines.push(`GUEST: ${order.customerName}`);
  lines.push(sep);
  for (const item of order.items) {
    lines.push(`${item.qty}x ${item.name}`);
    if (item.modifiers.length > 0) {
      lines.push(`   + ${item.modifiers.map((m) => m.label).join(", ")}`);
    }
    if (item.note) {
      lines.push(`   NOTE: ${item.note}`);
    }
  }
  if (order.orderNote) {
    lines.push(sep);
    lines.push(`ORDER NOTE: ${order.orderNote}`);
  }
  lines.push(sep);
  lines.push(`PAY: ${order.paymentStatus.toUpperCase()} (${order.paymentMethod.toUpperCase()})`);
  lines.push("");
  lines.push("");

  const init = Buffer.from([0x1b, 0x40]); // ESC @
  const body = Buffer.from(`${lines.join("\n")}\n`, "utf8");
  const cut = Buffer.from([0x1d, 0x56, 0x41, 0x03]); // GS V A 3
  return Buffer.concat([init, body, cut]);
}

export function buildKotPayload(order: OrderRecord, config: VenueConfig): KotTicketPayload {
  return {
    orderId: order.orderId,
    restaurantName: config.restaurantName,
    gstNumber: config.gstNumber,
    tableLabel: order.tableLabel,
    createdAt: order.createdAt,
    customerName: order.customerName,
    orderNote: order.orderNote,
    items: order.items,
    subtotal: order.subtotal,
    discountAmount: order.discountAmount,
    couponCode: order.couponCode,
    tax: order.tax,
    serviceCharge: order.serviceCharge,
    total: order.total,
    currencySymbol: config.currencySymbol,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    escPosBase64: buildEscPosBuffer(order, config).toString("base64"),
  };
}
