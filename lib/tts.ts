import "server-only";
import type { Channel } from "./types";

/**
 * ElevenLabs ile seslendirme. Ses: kanal ayarındaki settings.elevenlabs_voice_id
 * (panelden kendi sesinden klonlanır) ya da ELEVENLABS_VOICE_ID.
 */
const API = "https://api.elevenlabs.io/v1";

export function ttsConfigured() {
  return Boolean(process.env.ELEVENLABS_API_KEY);
}

export function voiceIdFor(channel: Channel): string | null {
  const v = (channel.settings as Record<string, unknown>)?.elevenlabs_voice_id;
  return (typeof v === "string" && v) || process.env.ELEVENLABS_VOICE_ID || null;
}

function key() {
  const k = process.env.ELEVENLABS_API_KEY;
  if (!k) throw new Error("ELEVENLABS_API_KEY tanımlı değil");
  return k;
}

/** Metni mp3'e çevirir; süreyi 128 kbps bitrate'ten hesaplar. */
export async function synthesize(text: string, voiceId: string) {
  const res = await fetch(`${API}/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key(), "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({
      text,
      model_id: process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2",
      voice_settings: { stability: 0.45, similarity_boost: 0.85, style: 0.15, use_speaker_boost: true },
    }),
  });
  if (!res.ok) throw new Error(`ElevenLabs TTS hatası ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, duration_sec: Math.round(((buf.length * 8) / 128_000) * 100) / 100 };
}

/** Kendi ses örneklerinden Instant Voice Clone oluşturur, voice_id döner. */
export async function cloneVoice(name: string, samples: { blob: Blob; filename: string }[]) {
  const form = new FormData();
  form.append("name", name);
  form.append("description", "İçerik ajanı paneli — kanal sahibinin kendi sesi");
  form.append("remove_background_noise", "true");
  for (const s of samples) form.append("files", s.blob, s.filename);

  const res = await fetch(`${API}/voices/add`, {
    method: "POST",
    headers: { "xi-api-key": key() },
    body: form,
  });
  if (!res.ok) throw new Error(`ElevenLabs klon hatası ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { voice_id: string };
  return json.voice_id;
}
