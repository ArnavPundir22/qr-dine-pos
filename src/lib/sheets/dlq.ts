import fs from "node:fs";
import path from "node:path";
import { getStore } from "@/lib/runtime";
import { notifyOpsAlert } from "@/lib/runtime/ops-alert";

export type DlqJobKind = "sheet_append" | "sheet_row_update" | "notification";

export interface DlqJob {
  id: string;
  kind: DlqJobKind;
  slug: string;
  sheetId?: string;
  saPoolKey?: string;
  payload: unknown;
  attempts: number;
  createdAt: string;
  lastError: string;
}

function getDlqDir(): string {
  return process.env.DLQ_DIR?.trim() || path.join(process.cwd(), "data", "dlq");
}

function getFilePath(slug: string): string {
  const safeSlug = slug.replace(/[^a-z0-9-_]/gi, "_");
  return path.join(getDlqDir(), `${safeSlug}.jsonl`);
}

async function _readSlugDlqUnlocked(slug: string): Promise<DlqJob[]> {
  const store = getStore();
  if (store.mode === "redis") {
    const lines = await store.listDlqJobs(slug);
    return lines
      .map((l) => {
        try {
          return JSON.parse(l) as DlqJob;
        } catch {
          return null;
        }
      })
      .filter((x): x is DlqJob => x !== null);
  }

  const filePath = getFilePath(slug);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const jobs: DlqJob[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      jobs.push(JSON.parse(line) as DlqJob);
    } catch {
      // Ignore corrupt partial line
    }
  }
  return jobs;
}

async function _writeSlugDlqUnlocked(slug: string, remaining: DlqJob[]): Promise<void> {
  const store = getStore();
  const lines = remaining.map((j) => JSON.stringify(j));

  if (store.mode === "redis") {
    await store.replaceDlqJobs(slug, lines);
    return;
  }

  const filePath = getFilePath(slug);
  if (remaining.length === 0) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return;
  }

  fs.mkdirSync(getDlqDir(), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${lines.join("\n")}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

export async function pushToDlq(job: DlqJob): Promise<void> {
  const store = getStore();
  const count = await store.withLock(`dlq:io:${job.slug}`, 10_000, async () => {
    const serialized = JSON.stringify(job);
    if (store.mode === "redis") {
      await store.pushDlqJob(job.slug, serialized);
    } else {
      const dir = getDlqDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(getFilePath(job.slug), `${serialized}\n`, "utf8");
    }
    return (await _readSlugDlqUnlocked(job.slug)).length;
  });

  if (count >= 10) {
    void notifyOpsAlert("DLQ depth threshold exceeded", { slug: job.slug, count });
  }
}

export async function listDlqJobs(slug?: string): Promise<DlqJob[]> {
  if (slug) return _readSlugDlqUnlocked(slug);
  const store = getStore();

  if (store.mode === "redis") {
    const lines = (await store.listAllDlqEntries()).flatMap((entry) => entry.jobs);
    return lines
      .map((l) => {
        try {
          return JSON.parse(l) as DlqJob;
        } catch {
          return null;
        }
      })
      .filter((x): x is DlqJob => x !== null);
  }

  const dir = getDlqDir();
  if (!fs.existsSync(dir)) return [];

  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => path.join(dir, f));

  const jobs: DlqJob[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        jobs.push(JSON.parse(line) as DlqJob);
      } catch {
        // Ignore corrupt partial line
      }
    }
  }
  return jobs;
}

export async function replaceDlqJobsForSlug(slug: string, remaining: DlqJob[]): Promise<void> {
  const store = getStore();
  await store.withLock(`dlq:io:${slug}`, 10_000, async () => {
    await _writeSlugDlqUnlocked(slug, remaining);
  });
}

/**
 * Atomically merges remaining failed jobs with any new jobs appended to the DLQ while replay ran.
 */
export async function finalizeDlqReplay(
  slug: string,
  attemptedIds: Set<string>,
  stillFailed: DlqJob[],
): Promise<number> {
  const store = getStore();
  return store.withLock(`dlq:io:${slug}`, 10_000, async () => {
    const current = await _readSlugDlqUnlocked(slug);
    const newlyArrived = current.filter((j) => !attemptedIds.has(j.id));
    const merged = [...stillFailed, ...newlyArrived];
    await _writeSlugDlqUnlocked(slug, merged);
    return merged.length;
  });
}

export async function getOldestDlqAgeSec(): Promise<number> {
  const jobs = await listDlqJobs();
  if (jobs.length === 0) return 0;
  let oldest = Date.now();
  for (const j of jobs) {
    const ts = Date.parse(j.createdAt);
    if (!Number.isNaN(ts) && ts < oldest) oldest = ts;
  }
  return Math.max(0, Math.floor((Date.now() - oldest) / 1000));
}
