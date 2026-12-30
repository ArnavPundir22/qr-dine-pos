import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getVendorSessionFromRequest } from "@/lib/security/auth";

export async function GET(req: NextRequest) {
  if (!getVendorSessionFromRequest(req)) {
    return apiError(401, "AUTH_REQUIRED", "Vendor authentication required.");
  }

  const root = process.cwd();
  const gsPath = path.join(root, "scripts", "google-apps-script-setup.gs");
  const templatesDir = path.join(root, "docs", "sheet-templates");

  let appsScript = "";
  try {
    appsScript = fs.readFileSync(gsPath, "utf8");
  } catch {
    appsScript = "// scripts/google-apps-script-setup.gs not found";
  }

  const templates: { name: string; content: string }[] = [];
  try {
    const files = fs
      .readdirSync(templatesDir)
      .filter((f) => f.endsWith(".csv"))
      .sort();
    for (const file of files) {
      templates.push({
        name: file,
        content: fs.readFileSync(path.join(templatesDir, file), "utf8"),
      });
    }
  } catch {
    // Ignore missing directory
  }

  return NextResponse.json({ appsScript, templates });
}
