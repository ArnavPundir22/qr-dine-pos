import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/http";
import { getStaffSessionFromRequest, isRoleAuthorized } from "@/lib/security/auth";
import { verifyDoubleSubmitCsrf } from "@/lib/security/csrf";
import { MAX_UPLOAD_BYTES, uploadValidatedImage } from "@/lib/security/upload";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  if (!verifyDoubleSubmitCsrf(req)) {
    return apiError(403, "CSRF_INVALID", "Invalid CSRF token.");
  }
  const { slug } = await context.params;
  const session = getStaffSessionFromRequest(req, slug);
  if (!isRoleAuthorized(session, slug, ["admin"])) {
    return apiError(401, "AUTH_REQUIRED", "Admin PIN required.");
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return apiError(400, "MISSING_FILE", "Multipart form field 'file' is required.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return apiError(400, "FILE_TOO_LARGE", "Image exceeds 2 MB size cap.");
  }

  const buf = Buffer.from(await file.arrayBuffer());
  const uploaded = await uploadValidatedImage({
    slug,
    buffer: buf,
    declaredMime: file.type,
    originalName: file.name,
  });

  if (!uploaded.ok) {
    return apiError(uploaded.status, uploaded.code, uploaded.message);
  }
  return NextResponse.json(
    {
      ok: true,
      url: uploaded.url,
      storage: uploaded.storage,
      ...(uploaded.warning ? { warning: uploaded.warning } : {}),
    },
    { status: 201 },
  );
}
