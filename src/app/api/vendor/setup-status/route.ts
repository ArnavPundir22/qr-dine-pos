import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStore } from "@/lib/runtime";
import { getVendorSessionFromRequest } from "@/lib/security/auth";
import { isCloudStorageConfigured } from "@/lib/security/upload";
import { isGoogleSheetsConfigured, listServiceAccountEmails } from "@/lib/sheets/pool";

export async function GET(req: NextRequest) {
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  return NextResponse.json({
    sheetsConfigured: isGoogleSheetsConfigured(),
    masterSheetId: process.env.MASTER_DIRECTORY_SHEET_ID?.trim() || "",
    serviceAccounts: listServiceAccountEmails(),
    storeMode: getStore().mode,
    s3Configured: isCloudStorageConfigured(),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
  });
}
