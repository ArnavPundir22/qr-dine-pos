import type { NextRequest } from "next/server";
import { getStore } from "@/lib/runtime";

export function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || "unknown";
  return req.headers.get("x-real-ip") || "127.0.0.1";
}

export async function checkRateLimit(key: string, windowSec: number, max: number) {
  return getStore().incrementRateLimit(key, windowSec, max);
}
