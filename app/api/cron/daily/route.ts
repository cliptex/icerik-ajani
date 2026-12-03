import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { researchTopics } from "@/lib/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

// Vercel Cron her sabah çağırır. Authorization: Bearer <CRON_SECRET>
// Kanal ayarı: settings.auto_research (varsayılan true), settings.daily_topics (varsayılan 5)
export async function GET(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ ok: false, error: "yetkisiz" }, { status: 401 });
  }

  const { data: channels, error } = await db().from("channels").select("id, name, settings");
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  const active = (channels ?? []).filter((c) => c.settings?.auto_research !== false);
  const results = await Promise.allSettled(
    active.map((c) => researchTopics(c.id, Number(c.settings?.daily_topics ?? 5)))
  );

  return NextResponse.json({
    ok: true,
    results: results.map((r, i) => ({
      channel: active[i].name,
      ok: r.status === "fulfilled",
      added: r.status === "fulfilled" ? r.value.topics?.length : 0,
      error: r.status === "rejected" ? String(r.reason?.message ?? r.reason) : undefined,
    })),
  });
}
