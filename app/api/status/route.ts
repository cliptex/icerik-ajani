import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { getVoiceProfile } from "@/lib/voice";

export const dynamic = "force-dynamic";

// Kurulum durumu (değerleri değil, varlığını döner)
export async function GET() {
  const env = (k: string) => Boolean(process.env[k]);
  const [{ data: yt }, { data: hb }, profile] = await Promise.all([
    db().from("youtube_accounts").select("channel_id, youtube_title"),
    db().from("app_settings").select("value").eq("key", "worker_heartbeat").maybeSingle(),
    getVoiceProfile(),
  ]);
  return NextResponse.json({
    ok: true,
    env: {
      supabase: env("SUPABASE_URL") && env("SUPABASE_SERVICE_ROLE_KEY"),
      gemini: env("GEMINI_API_KEY"),
      groq: env("GROQ_API_KEY"),
      anthropic: env("ANTHROPIC_API_KEY"),
      tavily: env("TAVILY_API_KEY"),
      cron: env("CRON_SECRET"),
      panel_password: env("PANEL_PASSWORD"),
      elevenlabs: env("ELEVENLABS_API_KEY"),
      google_oauth: env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"),
      youtube_upload: process.env.YOUTUBE_UPLOAD_ENABLED === "true",
      worker_dispatch: env("GITHUB_DISPATCH_TOKEN") && env("GITHUB_REPO"),
    },
    voice_profile: Boolean(profile),
    worker: (hb?.value as { at?: string; pexels?: boolean } | null) ?? null,
    youtube: yt ?? [],
  });
}
