import fs from "node:fs";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { VenueSnapshot } from "@/lib/domain/schemas";
import { getStore } from "@/lib/runtime";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import { getSupabaseStorageConfig } from "@/lib/security/upload";

function getSnapshotDir(): string {
  return process.env.SNAPSHOT_DIR?.trim() || path.join(process.cwd(), "data", "snapshots");
}

function getS3Client(): { client: S3Client; bucket: string } | null {
  const endpoint = process.env.S3_ENDPOINT?.trim();
  const bucket = process.env.S3_SNAPSHOT_BUCKET?.trim() || process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) return null;

  return {
    bucket,
    client: new S3Client({
      region: process.env.S3_REGION?.trim() || "auto",
      endpoint: endpoint || undefined,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: Boolean(endpoint),
    }),
  };
}

export async function saveSnapshotReplica(slug: string, snapshot: VenueSnapshot): Promise<void> {
  const store = getStore();
  const serialized = JSON.stringify(snapshot);

  if (store.mode === "redis") {
    await store.setJson(`snap:${slug}`, snapshot, 86400);
    const s3 = getS3Client();
    if (s3) {
      try {
        // Encrypt snapshot before S3 upload because S3_BUCKET may be a public asset bucket (e.g. Supabase public bucket)
        const encrypted = encryptSecret(serialized);
        await s3.client.send(
          new PutObjectCommand({
            Bucket: s3.bucket,
            Key: `snapshots/${slug}.json`,
            Body: encrypted,
            ContentType: "application/octet-stream",
          }),
        );
      } catch {
        // Snapshot S3 backup best-effort
      }
      return;
    }

    const supa = getSupabaseStorageConfig();
    if (supa) {
      try {
        const encrypted = encryptSecret(serialized);
        await fetch(
          `${supa.url}/storage/v1/object/${supa.snapshotBucket}/snapshots/${slug}.json`,
          {
            method: "POST",
            headers: {
              apikey: supa.secretKey,
              Authorization: `Bearer ${supa.secretKey}`,
              "Content-Type": "application/octet-stream",
              "x-upsert": "true",
            },
            body: encrypted,
          },
        );
      } catch {
        // Snapshot Supabase backup best-effort
      }
    }
    return;
  }

  try {
    const dir = getSnapshotDir();
    fs.mkdirSync(dir, { recursive: true });
    const safe = slug.replace(/[^a-z0-9-_]/gi, "_");
    fs.writeFileSync(path.join(dir, `${safe}.json`), serialized, "utf8");
  } catch {
    // Disk snapshot best-effort
  }
}

export async function loadSnapshotReplica(slug: string): Promise<VenueSnapshot | null> {
  const store = getStore();

  if (store.mode === "redis") {
    const cached = await store.getJson<VenueSnapshot>(`snap:${slug}`);
    if (cached) return { ...cached, fromFallbackSnapshot: true };

    const s3 = getS3Client();
    if (s3) {
      try {
        const res = await s3.client.send(
          new GetObjectCommand({ Bucket: s3.bucket, Key: `snapshots/${slug}.json` }),
        );
        const body = await res.Body?.transformToString("utf8");
        if (body) {
          const decrypted = decryptSecret(body);
          const parsed = JSON.parse(decrypted) as VenueSnapshot;
          await store.setJson(`snap:${slug}`, parsed, 86400);
          return { ...parsed, fromFallbackSnapshot: true };
        }
      } catch {
        return null;
      }
    }

    const supa = getSupabaseStorageConfig();
    if (supa) {
      try {
        const res = await fetch(
          `${supa.url}/storage/v1/object/authenticated/${supa.snapshotBucket}/snapshots/${slug}.json`,
          {
            headers: {
              apikey: supa.secretKey,
              Authorization: `Bearer ${supa.secretKey}`,
            },
          },
        );
        if (res.ok) {
          const body = await res.text();
          if (body) {
            const decrypted = decryptSecret(body);
            const parsed = JSON.parse(decrypted) as VenueSnapshot;
            await store.setJson(`snap:${slug}`, parsed, 86400);
            return { ...parsed, fromFallbackSnapshot: true };
          }
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  const safe = slug.replace(/[^a-z0-9-_]/gi, "_");
  const filePath = path.join(getSnapshotDir(), `${safe}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as VenueSnapshot;
    return { ...parsed, fromFallbackSnapshot: true };
  } catch {
    return null;
  }
}
