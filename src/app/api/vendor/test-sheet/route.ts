import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { isGoogleSheetsConfigured, verifySheetConnection } from "@/lib/sheets/pool";

const TestSheetSchema = z.object({
  sheetId: z.string().trim().min(10).max(128),
  saPoolKey: z.string().trim().min(2).max(32).default("sa_01"),
});

export async function POST(req: NextRequest) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }
  if (!isGoogleSheetsConfigured()) {
    return apiError(400, "SHEETS_NOT_CONFIGURED", "Set GOOGLE_SA_POOL_JSON first.");
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Malformed JSON.");
  }

  const parsed = TestSheetSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", "Enter a valid Google Sheet ID.");
  }

  try {
    const info = await verifySheetConnection(parsed.data.sheetId, parsed.data.saPoolKey);
    return NextResponse.json({ ok: true, ...info });
  } catch (err) {
    return apiError(
      400,
      "SHEET_UNREACHABLE",
      `Unable to open Google Sheet: ${(err as Error).message}. Ensure the spreadsheet is shared as Editor with the Service Account email.`,
    );
  }
}
