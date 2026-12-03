import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { handle, HttpError, readJson } from "@/lib/http";
import { downloadBuffer } from "@/lib/storage";
import { cloneVoice, ttsConfigured } from "@/lib/tts";

export const runtime = "nodejs";
export const maxDuration = 120;

const Body = z.object({
  paths: z.array(z.string().startsWith("voice-samples/")).min(1).max(10),
  name: z.string().min(2).max(60).default("Benim sesim"),
  consent: z.literal(true), // panelde "bu ses bana ait" onayı
});

// Kendi ses örneklerinden klon oluşturur ve TÜM kanalların ayarına voice_id yazar.
export const POST = handle(async (req) => {
  if (!ttsConfigured()) throw new HttpError("ELEVENLABS_API_KEY tanımlı değil", 412);
  const { paths, name } = await readJson(req, Body);

  const samples = await Promise.all(
    paths.map(async (p) => ({ blob: await downloadBuffer(p), filename: p.split("/").pop()! }))
  );
  const voiceId = await cloneVoice(name, samples);

  const { data: channels } = await db().from("channels").select("id, settings");
  for (const c of channels ?? []) {
    await db()
      .from("channels")
      .update({ settings: { ...(c.settings ?? {}), elevenlabs_voice_id: voiceId } })
      .eq("id", c.id);
  }
  return NextResponse.json({ ok: true, voice_id: voiceId });
});
