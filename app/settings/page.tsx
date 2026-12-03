"use client";

import { useEffect, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, post } from "@/components/api";
import type { Channel } from "@/lib/types";

interface Status {
  env: Record<string, boolean>;
  youtube: { channel_id: string; youtube_title: string | null }[];
}

const ENV_TR: Record<string, string> = {
  llm: "Yapay zekâ anahtarı (Anthropic veya Gemini)",
  llm_provider: "Ücretsiz Gemini kullanılıyor",
  web_search: "Web araması (Gemini için Tavily anahtarı)",
  supabase: "Supabase (veritabanı)",
  elevenlabs: "ElevenLabs (klon ses) — opsiyonel",
  google_oauth: "Google OAuth (YouTube bağlantısı)",
  youtube_upload: "Otomatik YouTube yükleme",
  worker_dispatch: "Render'ı anında başlat (GitHub token) — opsiyonel",
  cron: "Otomatik pilot zamanlayıcısı (CRON_SECRET)",
  panel_password: "Panel şifresi",
};

// Ses klonu için okunacak örnek metinler (farklı tonlar)
const SAMPLES = [
  "Merhaba, ben bu kanalın sesiyim. Bugün size pek bilinmeyen bir hikâye anlatacağım. Hazırsanız başlayalım, çünkü bu hikâyenin sonu tahmin ettiğinizden çok daha şaşırtıcı.",
  "Maçın seksen yedinci dakikasıydı. Skor bir bir, tribünler nefesini tutmuştu. Top ceza sahasına yükseldi ve o an, sezonun kaderini değiştiren bir kafa vuruşu geldi. Peki bu nasıl mümkün oldu?",
  "Bin dokuz yüz yetmiş üç yılında, küçük bir köyde garip bir olay yaşandı. Kayıtlar eksik, tanıklar çelişkili. Ama elimizdeki belgeler bize bazı ipuçları veriyor. Şimdi bunlara tek tek bakalım.",
];

export default function Settings() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [samples, setSamples] = useState<(string | null)[]>([null, null, null]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = async () => {
    const [c, s] = await Promise.all([
      api<{ channels: Channel[] }>("/api/channels"),
      api<Status>("/api/status"),
    ]);
    setChannels(c.channels);
    setStatus(s);
  };

  useEffect(() => {
    load().catch((e) => setMsg(e.message));
    const yt = new URLSearchParams(location.search).get("youtube");
    if (yt) setMsg(`YouTube: ${yt}`);
  }, []);

  const save = async (c: Channel, patch: Record<string, unknown>) => {
    try {
      await api(`/api/channels/${c.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await load();
      setMsg("Kaydedildi");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const clone = async () => {
    setBusy(true);
    try {
      const r = await post<{ voice_id: string }>("/api/voice/clone", {
        paths: samples.filter(Boolean),
        consent: true,
        name: "Kanal sahibi",
      });
      setMsg(`Ses klonlandı (${r.voice_id}). Artık "klon sesle oku" butonları çalışır.`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const voiceId = channels.find((c) => (c.settings as Record<string, unknown>)?.elevenlabs_voice_id)?.settings
    ?.elevenlabs_voice_id as string | undefined;

  return (
    <main>
      <h1>Ayarlar</h1>
      {msg && <div className="card small">{msg}</div>}

      <section className="card step">
        <h2>Entegrasyonlar</h2>
        {status &&
          Object.entries(status.env).map(([k, v]) => (
            <div key={k} className="small">
              {v ? "✅" : "⬜"} {ENV_TR[k] ?? k}
            </div>
          ))}
      </section>

      <section className="card step">
        <h2>Ses klonu {voiceId ? <span className="badge verified">hazır</span> : <span className="badge pending">yok</span>}</h2>
        <div className="small muted" style={{ marginBottom: 8 }}>
          Asıl önerim: videoları kendi sesinle bölüm bölüm kaydetmen; YouTube özgün içerik açısından en güvenlisi bu.
          Klon ses yalnızca kaydetmediğin bölümler için yedek. Klon kullanılan videolar YouTube'a otomatik olarak
          "yapay/sentetik içerik" beyanıyla yüklenir. Aşağıdaki 3 metni doğal tonda oku (her biri ~20-30 sn).
        </div>
        {SAMPLES.map((t, i) => (
          <div key={i} className="card" style={{ background: "var(--bg)" }}>
            <div className="prompter" style={{ fontSize: 16 }}>{t}</div>
            <Recorder
              compact
              target={{ kind: "sample" }}
              existingPath={samples[i]}
              onSaved={(path) => setSamples((s) => s.map((x, j) => (j === i ? path : x)))}
            />
          </div>
        ))}
        <label className="inline small" style={{ margin: "8px 0" }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          Bu kayıtlardaki ses bana ait ve klonlanmasına izin veriyorum.
        </label>
        <div>
          <button
            className="primary"
            disabled={busy || !consent || !status?.env.elevenlabs || samples.filter(Boolean).length < 2}
            onClick={clone}
            title={!status?.env.elevenlabs ? "ELEVENLABS_API_KEY eksik" : ""}
          >
            {busy ? "Klonlanıyor…" : "Sesimi klonla"}
          </button>
        </div>
      </section>

      {channels.map((c) => {
        const s = (c.settings ?? {}) as Record<string, unknown>;
        const yt = status?.youtube.find((y) => y.channel_id === c.id);
        return (
          <section key={c.id} className="card step">
            <h2>{c.name}</h2>
            <div className="grid2">
              <label className="small">Ton
                <textarea rows={2} defaultValue={c.tone ?? ""} onBlur={(e) => e.target.value !== (c.tone ?? "") && save(c, { tone: e.target.value })} />
              </label>
              <label className="small">Hedef kitle
                <textarea rows={2} defaultValue={c.audience ?? ""} onBlur={(e) => e.target.value !== (c.audience ?? "") && save(c, { audience: e.target.value })} />
              </label>
              <label className="small">Yasak konular (virgülle)
                <textarea rows={2} defaultValue={c.banned_topics.join(", ")}
                  onBlur={(e) => save(c, { banned_topics: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
              </label>
              <label className="small">Öncelikli kaynaklar (virgülle)
                <textarea rows={2} defaultValue={c.preferred_sources.join(", ")}
                  onBlur={(e) => save(c, { preferred_sources: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
              </label>
            </div>
            <div className="bar" style={{ marginTop: 10 }}>
              <label className="inline small">
                <input type="checkbox" defaultChecked={s.autopilot !== false}
                  onChange={(e) => save(c, { settings: { autopilot: e.target.checked } })} />
                Otomatik pilot açık
              </label>
              <label className="inline small">Günde hazırlanacak video
                <input type="number" min={0} max={5} defaultValue={Number(s.daily_videos ?? 1)} style={{ width: 60 }}
                  onBlur={(e) => save(c, { settings: { daily_videos: Number(e.target.value) } })} />
              </label>
              <label className="inline small">Araştırmada aday konu
                <input type="number" min={2} max={10} defaultValue={Number(s.daily_topics ?? 4)} style={{ width: 60 }}
                  onBlur={(e) => save(c, { settings: { daily_topics: Number(e.target.value) } })} />
              </label>
              <label className="inline small">Video süresi (dk)
                <input type="number" min={1} max={60} defaultValue={c.target_length_min} style={{ width: 60 }}
                  onBlur={(e) => save(c, { target_length_min: Number(e.target.value) })} />
              </label>
              <label className="inline small">YouTube kategori
                <select defaultValue={String(s.youtube_category_id ?? "22")}
                  onChange={(e) => save(c, { settings: { youtube_category_id: e.target.value } })}>
                  <option value="17">Spor</option>
                  <option value="27">Eğitim</option>
                  <option value="24">Eğlence</option>
                  <option value="22">Kişiler ve Bloglar</option>
                  <option value="25">Haber ve Politika</option>
                </select>
              </label>
            </div>
            <div style={{ marginTop: 10 }}>
              {yt ? (
                <span className="badge verified">YouTube: {yt.youtube_title ?? "bağlı"}</span>
              ) : null}
              <a href={`/api/youtube/connect?channel_id=${c.id}`}>
                <button disabled={!status?.env.google_oauth} title={!status?.env.google_oauth ? "GOOGLE_CLIENT_ID/SECRET eksik" : ""}>
                  {yt ? "Başka YouTube hesabı bağla" : "YouTube bağla"}
                </button>
              </a>
            </div>
          </section>
        );
      })}
    </main>
  );
}
