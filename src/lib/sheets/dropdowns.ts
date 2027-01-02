import type { sheets_v4 } from "googleapis";
import { withBackoff } from "./pool";

function headerStyleRequests(sheetId: number, colCount: number): sheets_v4.Schema$Request[] {
  return [
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: "gridProperties.frozenRowCount",
      },
    },
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: colCount },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.11, green: 0.098, blue: 0.09 },
            textFormat: { foregroundColor: { red: 0.96, green: 0.94, blue: 0.91 }, bold: true },
          },
        },
        fields: "userEnteredFormat(backgroundColor,textFormat)",
      },
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: colCount },
        properties: { pixelSize: 165 },
        fields: "pixelSize",
      },
    },
  ];
}

function listValidationRequest(
  sheetId: number,
  startRowIndex: number,
  endRowIndex: number | undefined,
  colIndex: number,
  values: string[],
  strict: boolean,
): sheets_v4.Schema$Request {
  return {
    setDataValidation: {
      range: {
        sheetId,
        startRowIndex,
        ...(endRowIndex !== undefined ? { endRowIndex } : {}),
        startColumnIndex: colIndex,
        endColumnIndex: colIndex + 1,
      },
      rule: {
        condition: {
          type: "ONE_OF_LIST",
          values: values.map((v) => ({ userEnteredValue: v })),
        },
        showCustomUi: true,
        strict,
      },
    },
  };
}

function rangeValidationRequest(
  sheetId: number,
  startRowIndex: number,
  colIndex: number,
  formula: string,
  strict: boolean,
): sheets_v4.Schema$Request {
  return {
    setDataValidation: {
      range: {
        sheetId,
        startRowIndex,
        startColumnIndex: colIndex,
        endColumnIndex: colIndex + 1,
      },
      rule: {
        condition: {
          type: "ONE_OF_RANGE",
          values: [{ userEnteredValue: formula }],
        },
        showCustomUi: true,
        strict,
      },
    },
  };
}

const CONFIG_DROPDOWNS: Record<string, { values: string[]; strict: boolean }> = {
  default_locale: { values: ["en", "hi", "es", "fr", "ar"], strict: false },
  supported_locales: { values: ["en", "en,hi", "en,hi,es", "hi", "en,fr"], strict: false },
  timezone: {
    values: ["Asia/Kolkata", "UTC", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York"],
    strict: false,
  },
  currency_symbol: { values: ["₹", "$", "€", "£", "AED"], strict: false },
  currency_code: { values: ["INR", "USD", "EUR", "GBP", "AED", "SGD"], strict: false },
  tax_percent: { values: ["0", "5", "12", "18"], strict: false },
  service_charge_percent: { values: ["0", "5", "10"], strict: false },
  is_open: { values: ["TRUE", "FALSE"], strict: true },
  room_service_enabled: { values: ["TRUE", "FALSE"], strict: true },
  group_table_view: { values: ["TRUE", "FALSE"], strict: true },
  waiter_cooldown_sec: { values: ["15", "30", "45", "60", "120"], strict: false },
  auto_print_kot: { values: ["TRUE", "FALSE"], strict: true },
  payment_mode: { values: ["counter_only", "online_only", "both"], strict: true },
  pay_before_kitchen: { values: ["TRUE", "FALSE"], strict: true },
  payment_provider: { values: ["none", "upi_static", "razorpay", "stripe"], strict: true },
  telegram_enabled: { values: ["TRUE", "FALSE"], strict: true },
};

async function getTabIdMap(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  operation: string,
  slug?: string,
): Promise<Map<string, number>> {
  const meta = await withBackoff(
    () => sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" }),
    { operation, slug },
  );
  const map = new Map<string, number>();
  for (const s of meta.data.sheets ?? []) {
    if (s.properties?.title && typeof s.properties.sheetId === "number") {
      map.set(s.properties.title, s.properties.sheetId);
    }
  }
  return map;
}

export async function applyMasterSheetDropdowns(
  sheets: sheets_v4.Sheets,
  masterId: string,
): Promise<number> {
  const tabs = await getTabIdMap(sheets, masterId, "masterDropdownMeta");
  const requests: sheets_v4.Schema$Request[] = [];

  const tenantsId = tabs.get("Tenants");
  if (tenantsId !== undefined) {
    requests.push(
      ...headerStyleRequests(tenantsId, 10),
      listValidationRequest(tenantsId, 1, undefined, 3, ["starter", "growth", "enterprise"], true),
      listValidationRequest(tenantsId, 1, undefined, 4, ["active", "suspended", "archived"], true),
      listValidationRequest(tenantsId, 1, undefined, 5, ["sa_01", "sa_02", "sa_03"], false),
    );
  }

  const auditId = tabs.get("Platform_Audit");
  if (auditId !== undefined) {
    requests.push(
      ...headerStyleRequests(auditId, 6),
      listValidationRequest(
        auditId,
        1,
        undefined,
        3,
        ["TENANT_CREATED", "TENANT_UPDATED", "TENANT_SUSPENDED", "PIN_RESET_ISSUED", "MIGRATION_APPLIED"],
        false,
      ),
    );
  }

  if (requests.length > 0) {
    await withBackoff(
      () => sheets.spreadsheets.batchUpdate({ spreadsheetId: masterId, requestBody: { requests } }),
      { operation: "applyMasterDropdowns" },
    );
  }
  return requests.length;
}

export async function syncConfigTabDropdowns(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  configRows: unknown[][],
  slug?: string,
  knownConfigSheetId?: number,
): Promise<void> {
  let configId = knownConfigSheetId;
  if (configId === undefined) {
    const tabs = await getTabIdMap(sheets, spreadsheetId, "configDropdownMeta", slug);
    configId = tabs.get("Config");
  }
  if (configId === undefined) return;

  // Clear prior Config!B2:B60 validations so reordered/new Config rows never inherit stale strict dropdowns
  const requests: sheets_v4.Schema$Request[] = [
    {
      setDataValidation: {
        range: {
          sheetId: configId,
          startRowIndex: 1,
          endRowIndex: 60,
          startColumnIndex: 1,
          endColumnIndex: 2,
        },
      },
    },
  ];

  for (let i = 1; i < configRows.length; i++) {
    const key = String(configRows[i]?.[0] ?? "").trim().toLowerCase();
    const spec = CONFIG_DROPDOWNS[key];
    if (spec) {
      requests.push(listValidationRequest(configId, i, i + 1, 1, spec.values, spec.strict));
    }
  }

  await withBackoff(
    () => sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } }),
    { operation: "syncConfigDropdowns", slug },
  );
}

export async function applyVenueSheetDropdowns(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  slug?: string,
): Promise<number> {
  const [tabs, existingRes] = await Promise.all([
    getTabIdMap(sheets, spreadsheetId, "venueDropdownMeta", slug),
    withBackoff(
      () =>
        sheets.spreadsheets.values.batchGet({
          spreadsheetId,
          ranges: ["Config!A1:A60", "Tables!C2:C200", "Menu!B2:B300"],
        }),
      { operation: "venueDropdownData", slug },
    ),
  ]);

  const configRows = existingRes.data.valueRanges?.[0]?.values ?? [];
  const tableZoneVals = (existingRes.data.valueRanges?.[1]?.values ?? [])
    .map((r) => String(r?.[0] ?? "").trim())
    .filter(Boolean);
  const menuCatVals = (existingRes.data.valueRanges?.[2]?.values ?? [])
    .map((r) => String(r?.[0] ?? "").trim())
    .filter(Boolean);

  const zones = Array.from(
    new Set([...tableZoneVals, "Main Dining", "VIP Hall", "Patio", "Garden Terrace", "Rooftop", "2nd Floor"]),
  );
  const categories = Array.from(
    new Set([
      ...menuCatVals,
      "Starters",
      "Appetizers",
      "Mains",
      "Breads & Rice",
      "Beverages",
      "Desserts",
      "Mocktails & Sips",
    ]),
  );

  const requests: sheets_v4.Schema$Request[] = [];

  const configId = tabs.get("Config");
  if (configId !== undefined) {
    requests.push(...headerStyleRequests(configId, 3));
    requests.push({
      setDataValidation: {
        range: { sheetId: configId, startRowIndex: 1, endRowIndex: 60, startColumnIndex: 1, endColumnIndex: 2 },
      },
    });
    for (let i = 1; i < configRows.length; i++) {
      const key = String(configRows[i]?.[0] ?? "").trim().toLowerCase();
      const spec = CONFIG_DROPDOWNS[key];
      if (spec) {
        requests.push(listValidationRequest(configId, i, i + 1, 1, spec.values, spec.strict));
      }
    }
  }

  const tablesId = tabs.get("Tables");
  if (tablesId !== undefined) {
    requests.push(
      ...headerStyleRequests(tablesId, 6),
      listValidationRequest(tablesId, 1, undefined, 2, zones, false),
      listValidationRequest(tablesId, 1, undefined, 3, ["table", "room"], true),
      listValidationRequest(tablesId, 1, undefined, 4, ["TRUE", "FALSE"], true),
    );
  }

  const menuId = tabs.get("Menu");
  if (menuId !== undefined) {
    requests.push(
      ...headerStyleRequests(menuId, 13),
      listValidationRequest(menuId, 1, undefined, 1, categories, false),
      listValidationRequest(menuId, 1, undefined, 5, ["veg", "vegan", "egg", "non-veg", "none"], true),
      listValidationRequest(menuId, 1, undefined, 7, ["TRUE", "FALSE"], true),
    );
  }

  const couponsId = tabs.get("Coupons");
  if (couponsId !== undefined) {
    requests.push(
      ...headerStyleRequests(couponsId, 7),
      listValidationRequest(couponsId, 1, undefined, 1, ["percent", "flat"], true),
      listValidationRequest(couponsId, 1, undefined, 6, ["TRUE", "FALSE"], true),
    );
  }

  const ordersId = tabs.get("Orders");
  if (ordersId !== undefined) {
    requests.push(
      ...headerStyleRequests(ordersId, 23),
      rangeValidationRequest(ordersId, 1, 3, "=Tables!$A$2:$A$200", false),
      rangeValidationRequest(ordersId, 1, 11, "=Coupons!$A$2:$A$100", false),
      listValidationRequest(
        ordersId,
        1,
        undefined,
        16,
        ["awaiting_payment", "pending", "preparing", "ready", "served", "cancelled"],
        true,
      ),
      listValidationRequest(ordersId, 1, undefined, 17, ["unpaid", "paid", "refunded"], true),
      listValidationRequest(
        ordersId,
        1,
        undefined,
        18,
        ["counter", "cash", "card_pos", "upi", "razorpay", "stripe"],
        true,
      ),
      listValidationRequest(ordersId, 1, undefined, 21, ["TRUE", "FALSE"], true),
    );
  }

  const callsId = tabs.get("Waiter_Calls");
  if (callsId !== undefined) {
    requests.push(
      ...headerStyleRequests(callsId, 9),
      rangeValidationRequest(callsId, 1, 2, "=Tables!$A$2:$A$200", false),
      listValidationRequest(callsId, 1, undefined, 4, ["waiter", "water", "bill", "clean", "other"], true),
      listValidationRequest(callsId, 1, undefined, 6, ["open", "acknowledged", "resolved"], true),
    );
  }

  const feedbackId = tabs.get("Feedback");
  if (feedbackId !== undefined) {
    requests.push(
      ...headerStyleRequests(feedbackId, 6),
      rangeValidationRequest(feedbackId, 1, 3, "=Tables!$A$2:$A$200", false),
      listValidationRequest(feedbackId, 1, undefined, 4, ["1", "2", "3", "4", "5"], true),
    );
  }

  const summaryId = tabs.get("Daily_Summary");
  if (summaryId !== undefined) {
    requests.push(...headerStyleRequests(summaryId, 2));
  }

  if (requests.length > 0) {
    await withBackoff(
      () => sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } }),
      { operation: "applyVenueDropdowns", slug },
    );
  }
  return requests.length;
}
