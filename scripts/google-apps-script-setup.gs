/**
 * TablePulse QR — 1-Click Google Sheets Provisioning Script
 *
 * Run this once at https://script.google.com when setting up Google Sheets
 * persistence without running a separate local GCP OAuth flow.
 *
 * NOTE: If GOOGLE_SA_POOL_JSON is not configured on your server, TablePulse QR
 * cannot create spreadsheets directly from the terminal. Running this script
 * inside your own Google account creates both spreadsheets immediately in your
 * Google Drive with all tabs, headers, styling, and Daily_Summary formulas.
 *
 * How to run:
 * 1. Go to https://script.google.com -> New project.
 * 2. Paste this entire file into Code.gs and save.
 * 3. Edit the VENUE_NAME, TIMEZONE, and SERVICE_ACCOUNT_EMAIL constants below.
 * 4. Select `setupQrDineSheets` in the toolbar and click Run.
 * 5. Approve Google Sheets permissions when prompted, then copy the logged Sheet IDs
 *    into `.env` (`MASTER_DIRECTORY_SHEET_ID`) and `/vendor`.
 */

var VENUE_NAME = "Cedar & Hearth Bistro";
var TIMEZONE = "Asia/Kolkata";
var CURRENCY_CODE = "INR";
var CURRENCY_SYMBOL = "₹";
var TAX_PERCENT = 5;
// Optional: paste your Google Cloud Service Account email (e.g. qrdine-sa@project.iam.gserviceaccount.com)
// to auto-share both spreadsheets as Editor. Leave blank to share manually later.
var SERVICE_ACCOUNT_EMAIL = "";

/**
 * Alias entry point so both setupTablePulseSheets() and setupQrDineSheets() work.
 */
function setupTablePulseSheets() {
  return setupQrDineSheets();
}

/**
 * Creates BOTH Master_Directory and an initial Venue spreadsheet in one run.
 */
function setupQrDineSheets() {
  var master = createMasterDirectorySheet();
  var venue = createVenueSheet(VENUE_NAME, TIMEZONE);

  Logger.log("=== TablePulse QR Sheets Created ===");
  Logger.log("MASTER_DIRECTORY_SHEET_ID=" + master.id);
  Logger.log("Master URL: " + master.url);
  Logger.log("VENUE_SHEET_ID=" + venue.id);
  Logger.log("Venue URL:  " + venue.url);

  if (SERVICE_ACCOUNT_EMAIL) {
    Logger.log("Shared both spreadsheets as Editor with: " + SERVICE_ACCOUNT_EMAIL);
  } else {
    Logger.log("Reminder: Share both spreadsheets as Editor with your Service Account email from GOOGLE_SA_POOL_JSON.");
  }

  return { master: master, venue: venue };
}

/**
 * Creates the Master_Directory spreadsheet (`Tenants` + `Platform_Audit`).
 */
function createMasterDirectorySheet() {
  var ss = SpreadsheetApp.create("TablePulse QR — Master_Directory");
  ss.setSpreadsheetTimeZone(TIMEZONE);

  var defaultSheet = ss.getSheets()[0];
  defaultSheet.setName("Tenants");

  setupHeaderRow_(defaultSheet, [
    "slug",
    "restaurant_name",
    "sheet_id",
    "plan",
    "status",
    "sa_pool_key",
    "owner_email",
    "owner_phone",
    "created_at",
    "notes",
  ]);

  var audit = ss.insertSheet("Platform_Audit");
  setupHeaderRow_(audit, [
    "event_id",
    "timestamp",
    "slug",
    "action",
    "actor",
    "details",
  ]);

  setListDropdown_(defaultSheet, 2, 1000, 4, ["starter", "growth", "enterprise"], false);
  setListDropdown_(defaultSheet, 2, 1000, 5, ["active", "suspended", "archived"], false);
  setListDropdown_(defaultSheet, 2, 1000, 6, ["sa_01", "sa_02", "sa_03"], true);
  setListDropdown_(audit, 2, 1000, 4, ["TENANT_CREATED", "TENANT_UPDATED", "TENANT_SUSPENDED", "PIN_RESET_ISSUED", "MIGRATION_APPLIED"], true);

  if (SERVICE_ACCOUNT_EMAIL) {
    ss.addEditor(SERVICE_ACCOUNT_EMAIL);
  }

  return { id: ss.getId(), url: ss.getUrl() };
}

/**
 * Creates an isolated 8-tab Venue spreadsheet with headers, starter Config,
 * Tables, and Daily_Summary local_date formulas.
 */
function createVenueSheet(venueName, timezone) {
  var name = venueName || VENUE_NAME;
  var tz = timezone || TIMEZONE;

  var ss = SpreadsheetApp.create(name + " — QR Dine POS");
  ss.setSpreadsheetTimeZone(tz);

  var configSheet = ss.getSheets()[0];
  configSheet.setName("Config");
  setupHeaderRow_(configSheet, ["key", "value", "description"]);

  var configRows = [
    ["schema_version", "001", "Schema migration version"],
    ["restaurant_name", name, "Venue display name"],
    ["tagline", "Fresh kitchen & table service", "Venue subtitle"],
    ["logo_url", "", "Logo URL (/api/uploads/... or https://...)"],
    ["brand_color", "#D97706", "Primary accent hex"],
    ["gst_number", "", "GSTIN / Tax ID printed on bills"],
    ["default_locale", "en", "Default menu language"],
    ["supported_locales", "en", "Comma-separated language codes"],
    ["timezone", tz, "IANA timezone for local_date"],
    ["currency_symbol", CURRENCY_SYMBOL, "Display currency symbol"],
    ["currency_code", CURRENCY_CODE, "ISO 4217 currency code"],
    ["tax_percent", TAX_PERCENT, "Tax percentage"],
    ["service_charge_percent", 0, "Service charge percentage"],
    ["is_open", true, "Accepting guest orders"],
    ["opening_hours_json", "{}", "Opening hours by weekday"],
    ["room_service_enabled", false, "Enable hotel room ordering"],
    ["group_table_view", false, "Show shared table tab"],
    ["waiter_cooldown_sec", 60, "Cooldown between repeat waiter calls"],
    ["auto_print_kot", false, "Auto emit KOT print event"],
    ["staff_pin_hash", "", "Populated automatically on first /vendor sync"],
    ["kitchen_pin_hash", "", "Populated automatically on first /vendor sync"],
    ["admin_pin_hash", "", "Populated automatically on first /vendor sync"],
    ["print_agent_token_hash", "", "Populated automatically when print token rotated"],
    ["qr_secret", "", "Populated automatically on first /vendor sync"],
    ["payment_mode", "counter_only", "counter_only | online_only | both"],
    ["pay_before_kitchen", false, "Hold awaiting_payment from kitchen"],
    ["payment_provider", "none", "none | upi_static | razorpay | stripe"],
    ["payment_key_id", "", "Public gateway key ID"],
    ["payment_secret_enc", "", "AES-256-GCM encrypted gateway API secret"],
    ["payment_webhook_secret_enc", "", "AES-256-GCM encrypted webhook signing secret"],
    ["upi_vpa", "", "Static UPI VPA"],
    ["upi_qr_url", "", "Merchant UPI QR image URL"],
    ["telegram_chat_id", "", "Primary/fallback Telegram group chat ID"],
    ["telegram_kitchen_chat_id", "", "Optional Kitchen/Chef Telegram group chat ID"],
    ["telegram_waiter_chat_id", "", "Optional Waiter/Billing Telegram group chat ID"],
    ["telegram_enabled", false, "Enable Telegram alerts"],
  ];
  configSheet.getRange(2, 1, configRows.length, 3).setValues(configRows);

  var tablesSheet = ss.insertSheet("Tables");
  setupHeaderRow_(tablesSheet, ["table_id", "label", "zone", "type", "active", "qr_version"]);
  tablesSheet.getRange(2, 1, 4, 6).setValues([
    ["T01", "Table 1", "Main Dining", "table", true, 1],
    ["T02", "Table 2", "Main Dining", "table", true, 1],
    ["T03", "Table 3", "Patio", "table", true, 1],
    ["T04", "Table 4", "Patio", "table", true, 1],
  ]);

  var menuSheet = ss.insertSheet("Menu");
  setupHeaderRow_(menuSheet, [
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
  ]);

  var couponsSheet = ss.insertSheet("Coupons");
  setupHeaderRow_(couponsSheet, [
    "code",
    "discount_type",
    "discount_value",
    "min_order_amount",
    "max_discount",
    "expires_at",
    "active",
  ]);

  var ordersSheet = ss.insertSheet("Orders");
  setupHeaderRow_(ordersSheet, [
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
  ]);

  var callsSheet = ss.insertSheet("Waiter_Calls");
  setupHeaderRow_(callsSheet, [
    "call_id",
    "created_at",
    "table_id",
    "table_label",
    "request_type",
    "note",
    "status",
    "handled_by",
    "resolved_at",
  ]);

  var feedbackSheet = ss.insertSheet("Feedback");
  setupHeaderRow_(feedbackSheet, [
    "feedback_id",
    "created_at",
    "order_id",
    "table_id",
    "rating",
    "comment",
  ]);

  var summarySheet = ss.insertSheet("Daily_Summary");
  setupHeaderRow_(summarySheet, ["metric", "value"]);
  summarySheet.getRange(2, 1, 5, 2).setValues([
    [
      "Today Gross Revenue",
      '=SUMIFS(INDIRECT("Orders!O2:O"), INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!Q2:Q"), "<>cancelled", INDIRECT("Orders!Q2:Q"), "<>awaiting_payment")',
    ],
    [
      "Today Paid Revenue",
      '=SUMIFS(INDIRECT("Orders!O2:O"), INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!R2:R"), "paid")',
    ],
    [
      "Today Order Count",
      '=COUNTIFS(INDIRECT("Orders!C2:C"), TEXT(TODAY(),"yyyy-mm-dd"), INDIRECT("Orders!Q2:Q"), "<>cancelled", INDIRECT("Orders!Q2:Q"), "<>awaiting_payment")',
    ],
    ["Open Waiter Calls", '=COUNTIF(INDIRECT("Waiter_Calls!G2:G"), "open")'],
    ["Average Guest Rating", '=IFERROR(AVERAGE(INDIRECT("Feedback!E2:E")), 0)'],
  ]);
  summarySheet.setColumnWidth(1, 240);
  summarySheet.setColumnWidth(2, 180);

  // Add spreadsheet dropdown validations across Config, Tables, Menu, Coupons, Orders, Waiter_Calls, Feedback
  var configDropdowns = {
    default_locale: { vals: ["en", "hi", "es", "fr", "ar"], allowInvalid: true },
    supported_locales: { vals: ["en", "en,hi", "en,hi,es", "hi", "en,fr"], allowInvalid: true },
    timezone: { vals: ["Asia/Kolkata", "UTC", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York"], allowInvalid: true },
    currency_symbol: { vals: ["₹", "$", "€", "£", "AED"], allowInvalid: true },
    currency_code: { vals: ["INR", "USD", "EUR", "GBP", "AED", "SGD"], allowInvalid: true },
    is_open: { vals: ["TRUE", "FALSE"], allowInvalid: false },
    room_service_enabled: { vals: ["TRUE", "FALSE"], allowInvalid: false },
    group_table_view: { vals: ["TRUE", "FALSE"], allowInvalid: false },
    auto_print_kot: { vals: ["TRUE", "FALSE"], allowInvalid: false },
    payment_mode: { vals: ["counter_only", "online_only", "both"], allowInvalid: false },
    pay_before_kitchen: { vals: ["TRUE", "FALSE"], allowInvalid: false },
    payment_provider: { vals: ["none", "upi_static", "razorpay", "stripe"], allowInvalid: false },
    telegram_enabled: { vals: ["TRUE", "FALSE"], allowInvalid: false },
  };
  for (var r = 0; r < configRows.length; r++) {
    var spec = configDropdowns[configRows[r][0]];
    if (spec) setListDropdown_(configSheet, r + 2, 1, 2, spec.vals, spec.allowInvalid);
  }
  setListDropdown_(tablesSheet, 2, 1000, 3, ["Main Dining", "VIP Hall", "Patio", "Garden Terrace", "Rooftop", "2nd Floor"], true);
  setListDropdown_(tablesSheet, 2, 1000, 4, ["table", "room"], false);
  setListDropdown_(tablesSheet, 2, 1000, 5, ["TRUE", "FALSE"], false);
  setListDropdown_(menuSheet, 2, 1000, 2, ["Starters", "Appetizers", "Mains", "Breads & Rice", "Beverages", "Desserts", "Mocktails & Sips"], true);
  setListDropdown_(menuSheet, 2, 1000, 6, ["veg", "vegan", "egg", "non-veg", "none"], false);
  setListDropdown_(menuSheet, 2, 1000, 8, ["TRUE", "FALSE"], false);
  setListDropdown_(couponsSheet, 2, 1000, 2, ["percent", "flat"], false);
  setListDropdown_(couponsSheet, 2, 1000, 7, ["TRUE", "FALSE"], false);
  setRangeDropdown_(ordersSheet, 2, 1000, 4, tablesSheet.getRange("A2:A200"));
  setRangeDropdown_(ordersSheet, 2, 1000, 12, couponsSheet.getRange("A2:A100"));
  setListDropdown_(ordersSheet, 2, 1000, 17, ["awaiting_payment", "pending", "preparing", "ready", "served", "cancelled"], false);
  setListDropdown_(ordersSheet, 2, 1000, 18, ["unpaid", "paid", "refunded"], false);
  setListDropdown_(ordersSheet, 2, 1000, 19, ["counter", "cash", "card_pos", "upi", "razorpay", "stripe"], false);
  setListDropdown_(ordersSheet, 2, 1000, 22, ["TRUE", "FALSE"], false);
  setRangeDropdown_(callsSheet, 2, 1000, 3, tablesSheet.getRange("A2:A200"));
  setListDropdown_(callsSheet, 2, 1000, 5, ["waiter", "water", "bill", "clean", "other"], false);
  setListDropdown_(callsSheet, 2, 1000, 7, ["open", "acknowledged", "resolved"], false);
  setRangeDropdown_(feedbackSheet, 2, 1000, 4, tablesSheet.getRange("A2:A200"));
  setListDropdown_(feedbackSheet, 2, 1000, 5, ["1", "2", "3", "4", "5"], false);

  if (SERVICE_ACCOUNT_EMAIL) {
    ss.addEditor(SERVICE_ACCOUNT_EMAIL);
  }

  return { id: ss.getId(), url: ss.getUrl() };
}

function setupHeaderRow_(sheet, headers) {
  var range = sheet.getRange(1, 1, 1, headers.length);
  range.setValues([headers]);
  range.setFontWeight("bold");
  range.setBackground("#1C1917");
  range.setFontColor("#F5F0E8");
  sheet.setFrozenRows(1);
  for (var i = 1; i <= headers.length; i++) {
    sheet.setColumnWidth(i, 160);
  }
}

function setListDropdown_(sheet, startRow, numRows, col, values, allowInvalid) {
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(allowInvalid).build();
  sheet.getRange(startRow, col, numRows, 1).setDataValidation(rule);
}

function setRangeDropdown_(sheet, startRow, numRows, col, range) {
  var rule = SpreadsheetApp.newDataValidation().requireValueInRange(range, true).setAllowInvalid(true).build();
  sheet.getRange(startRow, col, numRows, 1).setDataValidation(rule);
}
