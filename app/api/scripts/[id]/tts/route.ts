import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { fail, getChannel, getScript } from "@/lib/http";
import { uploadBuffer } from "@/lib/storage";
import { synthesize, ttsConfigured, voiceIdFor } from "@/lib/tts";

export const runtime = "nodejs";
export const maxDuration = 300;

// Kaydı eksik bölümleri (senin klon sesinle) seslendirir. Kaydettiğin bölümlere dokunmaz.
export async function POST(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  try {
    if (!ttsConfigured()) return fail("ELEVENLABS_API_KEY tanımlı değil", 412);
    const script = await getScript(params.id);
    const channel = await getChannel(script.channel_id);
    const voiceId = voiceIdFor(channel);
    if (!voiceId) return fail("Önce Ayarlar'dan sesini klonla (voice_id yok)", 412);

    const { data: takes } = await db().from("voice_takes").select("section_index").eq("script_id", script.id);
    const have = new Set((takes ?? []).map((t) => t.section_index));

    const parts = [
      { idx: -1, text: script.hook || "" },
      ...script.sections.map((s, i) => ({ idx: i, text: s.text })),
    ].filter((p) => p.text.trim() && !have.has(p.idx));

    const done: number[] = [];
    for (const p of parts) {
      const { buf, duration_sec } = await synthesize(p.text, voiceId);
      const path = await uploadBuffer(`takes/${script.id}/${p.idx}-tts-${Date.now()}.mp3`, buf, "audio/mpeg");
      const { error } = await db().from("voice_takes").upsert(
        { script_id: script.id, section_index: p.idx, audio_path: path, source: "tts", duration_sec },
        { onConflict: "script_id,section_index" }
      );
      if (error) throw new Error(error.message);
      done.push(p.idx);
    }
    return NextResponse.json({ ok: true, generated: done });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
