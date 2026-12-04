import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { getVoiceProfile } from "@/lib/voice";

export const dynamic = "force-dynamic";

// Senaryo çalışma alanı: senaryo + ses kayıtları + shorts + render işleri + yayın kuyruğu
export async function GET(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const script = await db().from("scripts").select("*").eq("id", params.id).single();
  if (script.error) return fail("Senaryo bulunamadı", 404);

  const [takes, shorts, topic, channel] = await Promise.all([
    db().from("voice_takes").select("*").eq("script_id", params.id).order("section_index"),
    db().from("shorts").select("*").eq("script_id", params.id).order("created_at"),
    db().from("topics").select("*").eq("id", script.data.topic_id).single(),
    db().from("channels").select("*").eq("id", script.data.channel_id).single(),
  ]);
  const shortIds = (shorts.data ?? []).map((s) => s.id);
  const [jobs, queue, yt] = await Promise.all([
    db()
      .from("render_jobs")
      .select("*")
      .or(`script_id.eq.${params.id}${shortIds.length ? `,short_id.in.(${shortIds.join(",")})` : ""}`)
      .order("created_at", { ascending: false }),
    db().from("publish_queue").select("*").eq("script_id", params.id).order("created_at", { ascending: false }),
    db().from("youtube_accounts").select("youtube_title").eq("channel_id", script.data.channel_id).maybeSingle(),
  ]);

  return NextResponse.json({
    ok: true,
    script: script.data,
    topic: topic.data,
    channel: channel.data,
    takes: takes.data ?? [],
    shorts: shorts.data ?? [],
    jobs: jobs.data ?? [],
    queue: queue.data ?? [],
    youtube: yt.data ?? null,
    capabilities: {
      tts: Boolean(process.env.ELEVENLABS_API_KEY),
      youtube_oauth: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      youtube_upload: process.env.YOUTUBE_UPLOAD_ENABLED === "true",
      voice_profile: Boolean(await getVoiceProfile()),
    },
  });
}
