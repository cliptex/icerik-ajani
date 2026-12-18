import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { getVoiceProfile } from "@/lib/voice";

export const dynamic = "force-dynamic";

// Kurulum durumu (değerleri değil, varlığını döner)
export async function GET() {
  const env = (k: string) => Boolean(process.env[k]);
  const [{ data: yt }, { data: hb }, profile, { data: busy }] = await Promise.all([
    db().from("youtube_accounts").select("channel_id, youtube_title"),
    db().from("app_settings").select("value").eq("key", "worker_heartbeat").maybeSingle(),
    getVoiceProfile(),
    // Worker uzun bir işteyken (seslendirme 1 saati bulabilir) heartbeat yazmaz;
    // son 2 saatte alınmış ve süren bir iş varsa worker canlı sayılır.
    db().from("render_jobs").select("updated_at").eq("status", "rendering")
      .gt("updated_at", new Date(Date.now() - 2 * 3600e3).toISOString())
      .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  type Heartbeat = { at?: string; pexels?: boolean; busy?: boolean };
  const beat = (hb?.value as Heartbeat | null) ?? null;
  const worker: Heartbeat | null = busy ? { ...(beat ?? {}), at: new Date().toISOString(), busy: true } : beat;
  return NextResponse.json({
    ok: true,
    env: {
      supabase: env("SUPABASE_URL") && env("SUPABASE_SERVICE_ROLE_KEY"),
      gemini: env("GEMINI_API_KEY"),
      groq: env("GROQ_API_KEY"),
      anthropic: env("ANTHROPIC_API_KEY"),
      tavily: env("TAVILY_API_KEY"),
      tmdb: env("TMDB_API_KEY"),
      cron: env("CRON_SECRET"),
      panel_password: env("PANEL_PASSWORD"),
      elevenlabs: env("ELEVENLABS_API_KEY"),
      google_oauth: env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"),
      youtube_upload: process.env.YOUTUBE_UPLOAD_ENABLED === "true",
      worker_dispatch: env("GITHUB_DISPATCH_TOKEN") && env("GITHUB_REPO"),
    },
    voice_profile: Boolean(profile),
    worker,
    youtube: yt ?? [],
  });
}
