import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB

export type DetectedImage = { ext: "jpg" | "png" | "webp"; mime: string };

function getUploadsRoot(): string {
  const dataDir = process.env.DATA_DIR?.trim();
  if (dataDir) return path.join(dataDir, "uploads");
  return path.join(process.cwd(), "data", "uploads");
}

export function getLocalUploadPath(slug: string, filename: string): string {
  const safeSlug = slug.replace(/[^a-z0-9-]/g, "");
  const safeFile = path.basename(filename);
  return path.join(getUploadsRoot(), safeSlug, safeFile);
}

export function detectImageMagicBytes(buf: Buffer): DetectedImage | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }

  return null;
}

export function resolvePublicUploadUrl(cdnBase: string, bucket: string, key: string): string {
  const normalizedBase = cdnBase.trim().replace(/\/+$/, "");
  const cleanKey = key.replace(/^\/+/, "");
  // Supabase S3 public object URLs require `/<bucket>` after `/storage/v1/object/public`
  if (normalizedBase.endsWith("/storage/v1/object/public")) {
    return `${normalizedBase}/${bucket}/${cleanKey}`;
  }
  return `${normalizedBase}/${cleanKey}`;
}

export interface SupabaseStorageConfig {
  url: string;
  secretKey: string;
  assetBucket: string;
  snapshotBucket: string;
}

export function getSupabaseStorageConfig(): SupabaseStorageConfig | null {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    "";
  if (!url || !secretKey) return null;
  return {
    url,
    secretKey,
    assetBucket:
      process.env.SUPABASE_STORAGE_BUCKET?.trim() ||
      process.env.S3_BUCKET?.trim() ||
      "qr-dine-assets",
    snapshotBucket:
      process.env.SUPABASE_SNAPSHOT_BUCKET?.trim() ||
      process.env.S3_SNAPSHOT_BUCKET?.trim() ||
      "qr-dine-snapshots",
  };
}

export function isCloudStorageConfigured(): boolean {
  const hasS3 = Boolean(
    process.env.S3_BUCKET?.trim() &&
      process.env.S3_ACCESS_KEY_ID?.trim() &&
      process.env.S3_SECRET_ACCESS_KEY?.trim() &&
      process.env.PUBLIC_CDN_BASE_URL?.trim(),
  );
  return hasS3 || Boolean(getSupabaseStorageConfig());
}

export async function uploadValidatedImage(params: {
  slug: string;
  buffer: Buffer;
  declaredMime: string;
  originalName: string;
}): Promise<
  | { ok: true; url: string; storage: "s3" | "supabase" | "local"; warning?: string }
  | { ok: false; status: 400 | 503; code: string; message: string }
> {
  if (params.buffer.length === 0 || params.buffer.length > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 400,
      code: "FILE_TOO_LARGE",
      message: "Image must be non-empty and under 2 MB.",
    };
  }

  const lowerName = params.originalName.toLowerCase();
  if (lowerName.endsWith(".svg") || params.declaredMime.includes("svg") || lowerName.includes("html")) {
    return {
      ok: false,
      status: 400,
      code: "UNSUPPORTED_FILE_TYPE",
      message: "SVG and HTML files are rejected for security. Upload JPG, PNG, or WebP.",
    };
  }

  const detected = detectImageMagicBytes(params.buffer);
  if (!detected) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_IMAGE_BYTES",
      message: "Invalid file header. Only genuine JPG, PNG, or WebP images are accepted.",
    };
  }

  const endpoint = process.env.S3_ENDPOINT?.trim();
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  const cdnBase = process.env.PUBLIC_CDN_BASE_URL?.trim()?.replace(/\/+$/, "");

  const safeSlug = params.slug.replace(/[^a-z0-9-]/g, "");
  const fileName = `${crypto.randomUUID()}.${detected.ext}`;
  const key = `uploads/${safeSlug}/${fileName}`;

  if (bucket && accessKeyId && secretAccessKey && cdnBase) {
    const client = new S3Client({
      region: process.env.S3_REGION?.trim() || "auto",
      endpoint: endpoint || undefined,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: Boolean(endpoint),
    });

    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: params.buffer,
          ContentType: detected.mime,
          CacheControl: "public, max-age=31536000, immutable",
        }),
      );
    } catch (err) {
      console.error("[upload] S3 upload error:", (err as Error)?.message ?? err);
      return {
        ok: false,
        status: 503,
        code: "STORAGE_UPLOAD_FAILED",
        message: "Object storage upload failed. Check S3 endpoint, bucket, region, and access keys.",
      };
    }

    return { ok: true, url: resolvePublicUploadUrl(cdnBase, bucket, key), storage: "s3" };
  }

  const supa = getSupabaseStorageConfig();
  if (supa) {
    try {
      const res = await fetch(`${supa.url}/storage/v1/object/${supa.assetBucket}/${key}`, {
        method: "POST",
        headers: {
          apikey: supa.secretKey,
          Authorization: `Bearer ${supa.secretKey}`,
          "Content-Type": detected.mime,
          "cache-control": "31536000",
          "x-upsert": "true",
        },
        body: new Uint8Array(params.buffer),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        console.error("[upload] Supabase upload error:", res.status, detail.slice(0, 160));
        return {
          ok: false,
          status: 503,
          code: "STORAGE_UPLOAD_FAILED",
          message: "Supabase storage upload failed. Check SUPABASE_URL, secret key, and bucket.",
        };
      }
    } catch (err) {
      console.error("[upload] Supabase upload error:", (err as Error)?.message ?? err);
      return {
        ok: false,
        status: 503,
        code: "STORAGE_UPLOAD_FAILED",
        message: "Supabase storage upload failed. Check SUPABASE_URL, secret key, and bucket.",
      };
    }
    return {
      ok: true,
      url: `${supa.url}/storage/v1/object/public/${supa.assetBucket}/${key}`,
      storage: "supabase",
    };
  }

  const targetPath = getLocalUploadPath(safeSlug, fileName);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, params.buffer);
  const ephemeralWarning =
    process.env.NODE_ENV === "production"
      ? "Saved on temporary server disk. Configure SUPABASE_URL + SUPABASE_SECRET_KEY or S3_* object storage so images survive restarts."
      : undefined;
  return {
    ok: true,
    url: `/api/uploads/${safeSlug}/${fileName}`,
    storage: "local",
    ...(ephemeralWarning ? { warning: ephemeralWarning } : {}),
  };
}
