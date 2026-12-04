import { NextResponse } from "next/server";
import { advanceFor } from "@/lib/autopilot";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// GitHub Actions (30 dk'da bir) ve Vercel Cron çağırır. Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ ok: false, error: "yetkisiz" }, { status: 401 });
  }
  // Bir adım ~2 dk sürebilir; 300 sn sınırını aşmamak için yeni adıma 150 sn'den sonra başlama
  const log = await advanceFor(150_000);
  return NextResponse.json({ ok: true, idle: log.at(-1)?.idle ?? true, log });
}
