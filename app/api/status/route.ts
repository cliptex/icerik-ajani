import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Ayarlar sayfası için: hangi entegrasyonlar yapılandırılmış (değerleri değil, varlığını döner)
export async function GET() {
  const env = (k: string) => Boolean(process.env[k]);
  const { data: yt } = await db().from("youtube_accounts").select("channel_id, youtube_title");
  return NextResponse.json({
    ok: true,
    env: {
      llm: env("ANTHROPIC_API_KEY") || env("GEMINI_API_KEY"),
      llm_provider: process.env.LLM_PROVIDER === "gemini" || (!env("ANTHROPIC_API_KEY") && env("GEMINI_API_KEY")),
      web_search: env("ANTHROPIC_API_KEY") && process.env.LLM_PROVIDER !== "gemini" ? true : env("TAVILY_API_KEY"),
      supabase: env("SUPABASE_URL") && env("SUPABASE_SERVICE_ROLE_KEY"),
      elevenlabs: env("ELEVENLABS_API_KEY"),
      google_oauth: env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"),
      youtube_upload: process.env.YOUTUBE_UPLOAD_ENABLED === "true",
      worker_dispatch: env("GITHUB_DISPATCH_TOKEN") && env("GITHUB_REPO"),
      cron: env("CRON_SECRET"),
      panel_password: env("PANEL_PASSWORD"),
    },
    youtube: yt ?? [],
  });
}
