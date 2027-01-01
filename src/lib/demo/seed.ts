import type {
  CouponRecord,
  MenuItem,
  OrderRecord,
  TableRecord,
  TenantRecord,
  VenueConfig,
  WaiterCallRecord,
} from "@/lib/domain/schemas";
import { hashPin } from "@/lib/security/crypto";

export const DEMO_SLUG = "saffron-courtyard";

export function isDemoEnabled(): boolean {
  if (process.env.NODE_ENV === "test") {
    return process.env.ENABLE_DEMO_TENANT !== "false";
  }
  return process.env.ENABLE_DEMO_TENANT === "true";
}

export function createDemoTenant(): TenantRecord {
  return {
    slug: DEMO_SLUG,
    restaurantName: "Saffron Courtyard & Suites",
    sheetId: "demo-saffron-courtyard",
    plan: "enterprise",
    status: "active",
    saPoolKey: "sa_01",
    ownerEmail: "owner@saffroncourtyard.example",
    ownerPhone: "+91 98110 44210",
    createdAt: "2026-12-01T08:00:00.000Z",
    notes: "Built-in isolated hospitality demo (no external Sheet credentials required)",
  };
}

export function createDemoConfig(): VenueConfig {
  return {
    schemaVersion: "001",
    restaurantName: "Saffron Courtyard & Suites",
    tagline: "Wood-Fired Dining & 24-Hour Room Service",
    logoUrl: "/images/demo/venue-emblem.svg",
    brandColor: "#D97706",
    gstNumber: "07AABCS4218R1Z4",
    defaultLocale: "en",
    supportedLocales: ["en", "hi"],
    timezone: "Asia/Kolkata",
    currencySymbol: "₹",
    currencyCode: "INR",
    taxPercent: 5,
    serviceChargePercent: 0,
    isOpen: true,
    openingHours: {
      mon: "07:00-23:30",
      tue: "07:00-23:30",
      wed: "07:00-23:30",
      thu: "07:00-23:30",
      fri: "07:00-23:59",
      sat: "07:00-23:59",
      sun: "07:00-23:30",
    },
    roomServiceEnabled: true,
    groupTableView: false,
    waiterCooldownSec: 60,
    autoPrintKot: false,
    staffPinHash: hashPin("1111"),
    kitchenPinHash: hashPin("2222"),
    adminPinHash: hashPin("9999"),
    printAgentTokenHash: "",
    qrSecret: "demo-qr-secret-saffron-courtyard-2026-secure-hmac",
    paymentMode: "both",
    payBeforeKitchen: false,
    paymentProvider: "upi_static",
    paymentKeyId: "demo_upi_key",
    paymentSecretEnc: "",
    paymentWebhookSecretEnc: "",
    upiVpa: "saffroncourtyard@upi",
    upiQrUrl: "",
    telegramChatId: "",
    telegramKitchenChatId: "",
    telegramWaiterChatId: "",
    telegramEnabled: false,
  };
}

export function createDemoTables(): TableRecord[] {
  return [
    { tableId: "T01", label: "Table 1", zone: "Main Courtyard", type: "table", active: true, qrVersion: 1 },
    { tableId: "T02", label: "Table 2", zone: "Main Courtyard", type: "table", active: true, qrVersion: 1 },
    { tableId: "T03", label: "Table 3", zone: "Garden Terrace", type: "table", active: true, qrVersion: 1 },
    { tableId: "T04", label: "Table 4", zone: "Garden Terrace", type: "table", active: true, qrVersion: 1 },
    { tableId: "R201", label: "Suite 201", zone: "2nd Floor East", type: "room", active: true, qrVersion: 1 },
    { tableId: "R204", label: "Suite 204", zone: "2nd Floor West", type: "room", active: true, qrVersion: 1 },
  ];
}

export function createDemoMenu(): MenuItem[] {
  return [
    {
      itemId: "ITM-101",
      category: "Small Plates",
      name: "Charcoal Paneer Tikka",
      description: "Cottage cheese marinated in smoked hung curd, Kashmiri chili, and carom seeds.",
      price: 340,
      dietType: "veg",
      imageUrl: "/images/demo/paneer-tikka.svg",
      available: true,
      prepTimeMins: 14,
      sortOrder: 10,
      modifiers: [
        {
          id: "portion",
          name: "Portion",
          required: true,
          maxSelect: 1,
          options: [
            { id: "half", label: "Half (4 pcs)", delta: 0 },
            { id: "full", label: "Full (8 pcs)", delta: 160 },
          ],
        },
        {
          id: "spice",
          name: "Spice Level",
          required: false,
          maxSelect: 1,
          options: [
            { id: "mild", label: "Mild", delta: 0 },
            { id: "medium", label: "Medium", delta: 0 },
            { id: "fiery", label: "Extra Chili", delta: 0 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "स्टार्टर्स",
          name: "चारकोल पनीर टिक्का",
          description: "भुने मसाले और दही में मेरिनेट किया हुआ पनीर।",
        },
      },
    },
    {
      itemId: "ITM-102",
      category: "Small Plates",
      name: "Crispy Lotus Stem",
      description: "Wok-tossed lotus root glazed in roasted sesame, honey, and toasted garlic.",
      price: 295,
      dietType: "vegan",
      imageUrl: "/images/demo/lotus-stem.svg",
      available: true,
      prepTimeMins: 12,
      sortOrder: 20,
      modifiers: [],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "स्टार्टर्स",
          name: "क्रिस्पी कमल ककड़ी",
          description: "तिल और भुने लहसुन के साथ कुरकुरी कमल ककड़ी।",
        },
      },
    },
    {
      itemId: "ITM-201",
      category: "Wood-Fired Mains",
      name: "Malabar Prawn Curry",
      description: "Wild-caught tiger prawns simmered in coconut milk, curry leaf, and tellicherry pepper.",
      price: 540,
      dietType: "non-veg",
      imageUrl: "/images/demo/prawn-curry.svg",
      available: true,
      prepTimeMins: 20,
      sortOrder: 30,
      modifiers: [
        {
          id: "pairing",
          name: "Add Pairing",
          required: false,
          maxSelect: 2,
          options: [
            { id: "appam", label: "2x Lace Appam", delta: 110 },
            { id: "redrice", label: "Matta Red Rice", delta: 95 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "मुख्य व्यंजन",
          name: "मालाबार प्रॉन्स करी",
          description: "नारियल दूध और करी पत्ते में पके झींगे।",
        },
      },
    },
    {
      itemId: "ITM-202",
      category: "Wood-Fired Mains",
      name: "24-Hour Dal Courtyard",
      description: "Slow-simmered black urad lentils finished with white butter and roasted fenugreek.",
      price: 380,
      dietType: "veg",
      imageUrl: "/images/demo/dal-courtyard.svg",
      available: true,
      prepTimeMins: 15,
      sortOrder: 40,
      modifiers: [
        {
          id: "addon",
          name: "Finish",
          required: false,
          maxSelect: 1,
          options: [
            { id: "butter", label: "Extra Cultured Butter", delta: 45 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "मुख्य व्यंजन",
          name: "24-आवर दाल कोर्टयार्ड",
          description: "धीमी आंच पर पकी काली उड़द दाल और सफेद मक्खन।",
        },
      },
    },
    {
      itemId: "ITM-203",
      category: "Wood-Fired Mains",
      name: "Old Delhi Butter Chicken",
      description: "Tandoor-roasted chicken tikka folded into velvety heirloom tomato makhani gravy.",
      price: 490,
      dietType: "non-veg",
      imageUrl: "/images/demo/butter-chicken.svg",
      available: true,
      prepTimeMins: 18,
      sortOrder: 50,
      modifiers: [
        {
          id: "bone",
          name: "Cut",
          required: true,
          maxSelect: 1,
          options: [
            { id: "boneless", label: "Boneless", delta: 0 },
            { id: "bone-in", label: "On the Bone", delta: 0 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "मुख्य व्यंजन",
          name: "पुरानी दिल्ली बटर चिकन",
          description: "तंदूरी चिकन टिक्का और मखनी टमाटर ग्रेवी।",
        },
      },
    },
    {
      itemId: "ITM-301",
      category: "Breads & Rice",
      name: "Garlic Butter Naan",
      description: "Blistered leavened flatbread brushed with roasted garlic and sea salt.",
      price: 95,
      dietType: "veg",
      imageUrl: "/images/demo/garlic-naan.svg",
      available: true,
      prepTimeMins: 8,
      sortOrder: 60,
      modifiers: [],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "रोटी और चावल",
          name: "गार्लिक बटर नान",
          description: "तंदूर में सिका लहसुन मक्खन नान।",
        },
      },
    },
    {
      itemId: "ITM-302",
      category: "Breads & Rice",
      name: "Saffron Dum Pulao",
      description: "Aged basmati rice steamed with Kashmir saffron threads, caramelized shallots, and mint.",
      price: 260,
      dietType: "vegan",
      imageUrl: "/images/demo/saffron-pulao.svg",
      available: true,
      prepTimeMins: 12,
      sortOrder: 70,
      modifiers: [],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "रोटी और चावल",
          name: "केसर दम पुलाव",
          description: "कश्मीरी केसर और बासमती चावल का पुलाव।",
        },
      },
    },
    {
      itemId: "ITM-401",
      category: "Craft Beverages",
      name: "Cardamom Cold Brew",
      description: "18-hour single-origin Chikmagalur cold brew infused with crushed green cardamom.",
      price: 210,
      dietType: "vegan",
      imageUrl: "/images/demo/cold-brew.svg",
      available: true,
      prepTimeMins: 5,
      sortOrder: 80,
      modifiers: [
        {
          id: "milk",
          name: "Milk Option",
          required: false,
          maxSelect: 1,
          options: [
            { id: "black", label: "Black (No Milk)", delta: 0 },
            { id: "oat", label: "Oat Milk", delta: 40 },
          ],
        },
      ],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "पेय पदार्थ",
          name: "इलायची कोल्ड ब्रू",
          description: "हरी इलायची के साथ धीमी गति से तैयार कोल्ड ब्रू कॉफी।",
        },
      },
    },
    {
      itemId: "ITM-402",
      category: "Craft Beverages",
      name: "Kokum & Mint Cooler",
      description: "Coastal kokum reduction shaken with muddled garden mint and sparkling water.",
      price: 175,
      dietType: "vegan",
      imageUrl: "/images/demo/kokum-cooler.svg",
      available: true,
      prepTimeMins: 5,
      sortOrder: 90,
      modifiers: [],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "पेय पदार्थ",
          name: "कोकम मिंट कूलर",
          description: "ताजे पुदीने और सोडा के साथ कोकम पेय।",
        },
      },
    },
    {
      itemId: "ITM-501",
      category: "Desserts",
      name: "Rose Pistachio Kulfi",
      description: "Traditional reduced-milk kulfi dusted with Iranian pistachio and dried rose petals.",
      price: 190,
      dietType: "veg",
      imageUrl: "/images/demo/kulfi.svg",
      available: true,
      prepTimeMins: 5,
      sortOrder: 100,
      modifiers: [],
      availabilityWindow: "",
      translations: {
        hi: {
          category: "मिठाई",
          name: "रोज पिस्ता कुल्फी",
          description: "पिस्ता और गुलाब की पंखुड़ियों के साथ पारंपरिक कुल्फी।",
        },
      },
    },
  ];
}

export function createDemoCoupons(): CouponRecord[] {
  return [
    {
      code: "COURTYARD10",
      discountType: "percent",
      discountValue: 10,
      minOrderAmount: 400,
      maxDiscount: 150,
      expiresAt: "2027-12-31T23:59:59.000Z",
      active: true,
    },
    {
      code: "SUITE100",
      discountType: "flat",
      discountValue: 100,
      minOrderAmount: 700,
      maxDiscount: 100,
      expiresAt: "2027-12-31T23:59:59.000Z",
      active: true,
    },
  ];
}

export function createInitialDemoOrders(): OrderRecord[] {
  const now = Date.now();
  const t1 = new Date(now - 9 * 60 * 1000).toISOString();
  const t2 = new Date(now - 3 * 60 * 1000).toISOString();
  const localDate = t1.slice(0, 10);

  return [
    {
      orderId: "ORD-20261230-4A19",
      createdAt: t1,
      localDate,
      tableId: "T02",
      tableLabel: "Table 2 (Main Courtyard)",
      customerName: "Ananya Verma",
      customerPhone: "9811022109",
      items: [
        {
          id: "ITM-101",
          name: "Charcoal Paneer Tikka",
          qty: 1,
          unitPrice: 500,
          modifiers: [{ id: "full", label: "Full (8 pcs)", delta: 160 }],
          note: "Mint chutney on side",
          lineTotal: 500,
        },
        {
          id: "ITM-301",
          name: "Garlic Butter Naan",
          qty: 2,
          unitPrice: 95,
          modifiers: [],
          note: "",
          lineTotal: 190,
        },
      ],
      itemsSummary: "1x Charcoal Paneer Tikka [Full (8 pcs)] (Mint chutney on side), 2x Garlic Butter Naan",
      subtotal: 690,
      discountAmount: 0,
      couponCode: "",
      tax: 34.5,
      serviceCharge: 0,
      total: 724.5,
      orderNote: "",
      status: "preparing",
      paymentStatus: "unpaid",
      paymentMethod: "counter",
      paymentTxnId: "",
      updatedAt: new Date(now - 6 * 60 * 1000).toISOString(),
      kotPrinted: true,
      idempotencyKey: "demo-seed-1",
    },
    {
      orderId: "ORD-20261230-8B72",
      createdAt: t2,
      localDate,
      tableId: "R201",
      tableLabel: "Suite 201 (2nd Floor East)",
      customerName: "Rohan Malhotra",
      customerPhone: "9876501122",
      items: [
        {
          id: "ITM-201",
          name: "Malabar Prawn Curry",
          qty: 1,
          unitPrice: 650,
          modifiers: [{ id: "appam", label: "2x Lace Appam", delta: 110 }],
          note: "",
          lineTotal: 650,
        },
      ],
      itemsSummary: "1x Malabar Prawn Curry [2x Lace Appam]",
      subtotal: 650,
      discountAmount: 0,
      couponCode: "",
      tax: 32.5,
      serviceCharge: 0,
      total: 682.5,
      orderNote: "Ring bell gently",
      status: "pending",
      paymentStatus: "paid",
      paymentMethod: "upi",
      paymentTxnId: "upi_demo_88219",
      updatedAt: t2,
      kotPrinted: false,
      idempotencyKey: "demo-seed-2",
    },
  ];
}

export function createInitialDemoWaiterCalls(): WaiterCallRecord[] {
  const created = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  return [
    {
      callId: "CALL-20261230-3D10",
      createdAt: created,
      tableId: "T03",
      tableLabel: "Table 3 (Garden Terrace)",
      requestType: "water",
      note: "Chilled still water for four",
      status: "open",
      handledBy: "",
      resolvedAt: "",
    },
  ];
}
