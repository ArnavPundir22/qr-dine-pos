import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getLocalUploadPath } from "@/lib/security/upload";

const SAFE_SLUG_RE = /^[a-z0-9-]{2,32}$/;
const SAFE_FILE_RE = /^[a-f0-9-]{8,64}\.(jpg|png|webp)$/;

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ slug: string; filename: string }> },
) {
  const { slug, filename } = await context.params;
  if (!SAFE_SLUG_RE.test(slug) || !SAFE_FILE_RE.test(filename)) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const filePath = getLocalUploadPath(slug, filename);
  if (!fs.existsSync(filePath)) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const ext = path.extname(filename).slice(1).toLowerCase();
  const mime = MIME_BY_EXT[ext] || "application/octet-stream";
  const body = fs.readFileSync(filePath);

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(body.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
