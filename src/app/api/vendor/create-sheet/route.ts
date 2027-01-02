import { google } from "googleapis";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { currencySymbolForCode } from "@/lib/domain/defaults";
import type { TenantRecord } from "@/lib/domain/schemas";
import { apiError } from "@/lib/http";
import { migration001InitialSchema } from "@/lib/migrations/001_initial_schema";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import {
  getSheetsClient,
  initializeMasterDirectorySheet,
  isGoogleSheetsConfigured,
  parseServiceAccountPool,
  withBackoff,
} from "@/lib/sheets/pool";
import { registerTenant, resolveTenant } from "@/lib/sheets/tenant-resolver";

const CreateSheetSchema = z.object({
  kind: z.enum(["venue", "master"]).default("venue"),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,32}$/)
    .optional(),
  title: z.string().trim().min(2).max(100).optional(),
  restaurantName: z.string().trim().min(2).max(80).optional(),
  ownerEmail: z.string().email().optional().or(z.literal("")),
  ownerPhone: z.string().trim().max(24).optional().default(""),
  saPoolKey: z.string().trim().min(2).max(32).default("sa_01"),
  plan: z.enum(["starter", "growth", "enterprise"]).default("starter"),
  currencyCode: z.string().trim().min(3).max(4).default("INR"),
  timezone: z.string().trim().min(3).max(64).default("Asia/Kolkata"),
  taxPercent: z.number().min(0).max(40).default(5),
  tableCount: z.number().int().min(1).max(100).default(6),
  roomCount: z.number().int().min(0).max(200).default(0),
  adminPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  staffPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  kitchenPin: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  includeSampleMenu: z.boolean().default(false),
  registerTenant: z.boolean().default(false),
});

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  const pool = parseServiceAccountPool();
  if (Object.keys(pool).length === 0) {
    return apiError(
      400,
      "SHEETS_NOT_CONFIGURED",
      "GOOGLE_SA_POOL_JSON is not configured in .env. Configure a Google Cloud Service Account JSON to auto-create spreadsheets, or use scripts/google-apps-script-setup.gs at script.google.com.",
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = CreateSheetSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message || "Invalid fields.", {
      details: parsed.error.flatten(),
    });
  }

  const d = parsed.data;
  const venueName = d.restaurantName || d.title || "New TablePulse Venue";
  const sheetTitle =
    d.title || (d.kind === "master" ? "TablePulse Master_Directory" : `${venueName} — TablePulse QR`);
  const effectiveSlug =
    d.slug ||
    venueName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) ||
    `venue-${Date.now().toString(36)}`;

  if (d.kind === "venue" && d.registerTenant && (await resolveTenant(effectiveSlug))) {
    return apiError(409, "TENANT_EXISTS", `Slug "${effectiveSlug}" is already registered.`);
  }

  try {
    const sheets = getSheetsClient(d.saPoolKey);
    const created = await withBackoff(
      () =>
        sheets.spreadsheets.create({
          requestBody: {
            properties: {
              title: sheetTitle,
              timeZone: d.timezone,
            },
          },
        }),
      { operation: d.kind === "master" ? "createMasterSpreadsheet" : "createVenueSpreadsheet", slug: effectiveSlug },
    );

    const spreadsheetId = created.data.spreadsheetId;
    if (!spreadsheetId) {
      return apiError(500, "SHEET_CREATE_FAILED", "Google Sheets API did not return a spreadsheetId.");
    }

    const tenantStub: TenantRecord = {
      slug: effectiveSlug,
      restaurantName: venueName,
      sheetId: spreadsheetId,
      plan: d.plan,
      status: "active",
      saPoolKey: d.saPoolKey,
      ownerEmail: d.ownerEmail || "",
      ownerPhone: d.ownerPhone,
      createdAt: new Date().toISOString(),
      notes: "Auto-created via /api/vendor/create-sheet",
    };

    if (d.kind === "master") {
      await initializeMasterDirectorySheet(spreadsheetId, d.saPoolKey);
    } else {
      await migration001InitialSchema.up({
        sheets,
        spreadsheetId,
        slug: effectiveSlug,
        timezone: d.timezone,
        tenant: tenantStub,
        seed: {
          restaurantName: venueName,
          currencyCode: d.currencyCode,
          currencySymbol: currencySymbolForCode(d.currencyCode),
          timezone: d.timezone,
          taxPercent: d.taxPercent,
          adminPin: d.adminPin,
          staffPin: d.staffPin,
          kitchenPin: d.kitchenPin,
          tableCount: d.tableCount,
          roomCount: d.roomCount,
          includeSampleMenu: d.includeSampleMenu,
        },
      });
    }

    // Optional Drive sharing with ownerEmail (graceful fallback if Drive API is not enabled)
    let sharedWithOwner = false;
    let shareNote = "";
    if (d.ownerEmail) {
      try {
        const creds = pool[d.saPoolKey] ?? Object.values(pool)[0];
        if (creds?.client_email && creds?.private_key) {
          const driveAuth = new google.auth.JWT({
            email: creds.client_email,
            key: creds.private_key.replace(/\\n/g, "\n"),
            scopes: ["https://www.googleapis.com/auth/drive.file"],
          });
          const drive = google.drive({ version: "v3", auth: driveAuth });
          await drive.permissions.create({
            fileId: spreadsheetId,
            sendNotificationEmail: false,
            requestBody: {
              type: "user",
              role: "writer",
              emailAddress: d.ownerEmail,
            },
          });
          sharedWithOwner = true;
        }
      } catch (shareErr) {
        shareNote = `Spreadsheet created, but Drive sharing skipped (${(shareErr as Error).message}).`;
      }
    }

    if (d.kind === "venue" && d.registerTenant && isGoogleSheetsConfigured()) {
      await registerTenant(tenantStub);
    }

    const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
    return NextResponse.json(
      {
        ok: true,
        kind: d.kind,
        title: sheetTitle,
        spreadsheetId,
        spreadsheetUrl,
        sheetId: spreadsheetId,
        sheetUrl: spreadsheetUrl,
        sharedWithOwner,
        shareNote,
        registered: Boolean(d.kind === "venue" && d.registerTenant && isGoogleSheetsConfigured()),
        tenant: d.kind === "venue" && d.registerTenant ? tenantStub : undefined,
      },
      { status: 201 },
    );
  } catch (err) {
    const rawMsg = (err as Error).message || "Unknown Google API error";
    const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
    if (status === 403 || /permission/i.test(rawMsg)) {
      const saEmail = pool[d.saPoolKey]?.client_email || Object.values(pool)[0]?.client_email || "";
      return apiError(
        403,
        "SHEET_CREATE_FORBIDDEN",
        `Google Service Accounts without Workspace Shared Drive have 0 GB Drive storage quota and cannot create new blank files (${rawMsg}). Create a blank spreadsheet at sheets.new, share it as Editor with ${saEmail || "your Service Account email"}, then paste its Sheet ID here.`,
      );
    }
    return apiError(
      400,
      "SHEET_CREATE_FAILED",
      `Failed to auto-create Google Sheet: ${rawMsg}`,
    );
  }
}
