import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({
    ok: true,
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}
