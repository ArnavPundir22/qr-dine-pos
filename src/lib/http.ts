import { NextResponse } from "next/server";

export function apiError(
  status: number,
  code: string,
  message: string,
  extra?: { retryAfterSec?: number; details?: unknown },
): NextResponse {
  const headers: Record<string, string> = {};
  if (extra?.retryAfterSec) {
    headers["Retry-After"] = String(extra.retryAfterSec);
  }
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(extra?.retryAfterSec ? { retryAfterSec: extra.retryAfterSec } : {}),
        ...(extra?.details ? { details: extra.details } : {}),
      },
    },
    { status, headers },
  );
}
