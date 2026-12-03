import { NextResponse } from "next/server";
import { advanceOnce } from "@/lib/autopilot";
import { handle } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

// Panel "Şimdi çalıştır": tarayıcı bunu idle olana kadar art arda çağırır (canlı ilerleme)
export const POST = handle(async () => NextResponse.json({ ok: true, ...(await advanceOnce()) }));
