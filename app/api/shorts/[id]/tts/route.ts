import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { fail, getChannel, getShort, getTopic } from "@/lib/http";
import { uploadBuffer } from "@/lib/storage";
import { synthesize, ttsConfigured, voiceIdFor } from "@/lib/tts";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  try {
    if (!ttsConfigured()) return fail("ELEVENLABS_API_KEY tanımlı değil", 412);
    const short = await getShort(params.id);
    const topic = await getTopic(short.topic_id);
    const voiceId = voiceIdFor(await getChannel(topic.channel_id));
    if (!voiceId) return fail("Önce Ayarlar'dan sesini klonla (voice_id yok)", 412);

    const { buf, duration_sec } = await synthesize(short.text, voiceId);
    const path = await uploadBuffer(`shorts/${short.id}/voice-tts-${Date.now()}.mp3`, buf, "audio/mpeg");
    const { error } = await db()
      .from("shorts")
      .update({ audio_path: path, audio_source: "tts", duration_sec: Math.round(duration_sec) })
      .eq("id", short.id);
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true, path });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
