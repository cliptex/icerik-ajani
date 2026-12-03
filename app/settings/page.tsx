"use client";

import { useCallback, useEffect, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, mediaUrl, post } from "@/components/api";
import { SetupChecklist, useStatus } from "@/components/Setup";
import type { Channel } from "@/lib/types";

// Ses profili için okunacak metinler: Türkçedeki seslerin çoğunu kapsar, farklı tonlar içerir.
const SAMPLES = [
  "Merhaba, ben bu kanalın sesiyim. Bugün size pek bilinmeyen bir hikâyeyi anlatacağım. Hazırsanız başlayalım, çünkü bu hikâyenin sonu tahmin ettiğinizden çok daha şaşırtıcı.",
  "Maçın seksen yedinci dakikasıydı. Skor bir bir, tribünler nefesini tutmuştu. Top ceza sahasına yükseldi ve o an, sezonun kaderini değiştiren bir kafa vuruşu geldi. Peki bu nasıl mümkün oldu?",
  "Bin dokuz yüz yetmiş üç yılında, küçük bir köyde garip bir olay yaşandı. Kayıtlar eksik, tanıklar çelişkili. Ama elimizdeki belgeler bize bazı ipuçları veriyor. Şimdi bunlara tek tek bakalım.",
];

interface VoiceState {
  profile: { ref_paths: string[]; created_at: string; test_path?: string; tested_at?: string } | null;
  test: { status: string; error: string | null; created_at: string } | null;
}

export default function Settings() {
  const { status, reload: reloadStatus } = useStatus();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [testUrl, setTestUrl] = useState("");
  const [samples, setSamples] = useState<(string | null)[]>([null, null, null]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | null>(null);

  const loadVoice = useCallback(async () => {
    const v = await api<VoiceState>("/api/voice/profile");
    setVoice(v);
    if (v.profile?.test_path) setTestUrl(await mediaUrl(v.profile.test_path).catch(() => ""));
    return v;
  }, []);

  const loadChannels = () => api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels));

  useEffect(() => {
    loadChannels().catch((e) => setMsg({ text: e.message, err: true }));
    loadVoice().catch(() => {});
    const yt = new URLSearchParams(location.search).get("youtube");
    if (yt) setMsg({ text: `YouTube: ${yt}` });
  }, [loadVoice]);

  // Deneme sesi hazırlanırken 20 sn'de bir kontrol et
  const testPending = voice?.test && (voice.test.status === "queued" || voice.test.status === "rendering");
  useEffect(() => {
    if (!testPending) return;
    const t = setInterval(() => loadVoice().catch(() => {}), 20000);
    return () => clearInterval(t);
  }, [testPending, loadVoice]);

  const saveProfile = async () => {
    setBusy(true);
    try {
      await post("/api/voice/profile", { paths: samples.filter(Boolean), consent: true });
      setMsg({ text: "Ses profili kaydedildi. Deneme sesi hazırlanıyor (worker çalışınca birkaç dakika sürer)." });
      setSamples([null, null, null]);
      await loadVoice();
      reloadStatus();
    } catch (e) {
      setMsg({ text: (e as Error).message, err: true });
    } finally {
      setBusy(false);
    }
  };

  const save = async (c: Channel, patch: Record<string, unknown>) => {
    try {
      await api(`/api/channels/${c.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await loadChannels();
      setMsg({ text: `${c.name}: kaydedildi` });
    } catch (e) {
      setMsg({ text: (e as Error).message, err: true });
    }
  };

  const recorded = samples.filter(Boolean).length;

  return (
    <main>
      <h1>Ayarlar</h1>
      {msg && <div className={`card small ${msg.err ? "setup warn" : ""}`}>{msg.text}</div>}

      <SetupChecklist status={status} />

      {/* ── Ses profili ── */}
      <section className="card step" id="ses">
        <h2>
          🎙 Ses profili
          {voice?.profile ? <span className="badge verified">kayıtlı</span> : <span className="badge pending">yok</span>}
        </h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Aşağıdaki 3 metni doğal tonunla oku (her biri ~15 sn). Bu kayıtlardan sesinin bir modeli çıkarılır ve
          her video bu modelle <b>senin sesinle</b> seslendirilir; her video için ayrıca konuşman gerekmez.
          Kendi sesini klonlayıp seslendirme yapmak YouTube'da beyan gerektirmez. İstediğin bölümü panelden kendin de kaydedebilirsin.
        </p>
        <ul className="small muted" style={{ marginTop: 0 }}>
          <li>Sessiz bir oda, ağzına 15–20 cm uzaklıkta telefon/kulaklık mikrofonu yeterli.</li>
          <li>Müzik, yankı ve arka plan sesi olmasın; aceleye gerek yok, anlatır gibi oku.</li>
        </ul>

        {voice?.profile && (
          <div className="step-status">
            Profil: {voice.profile.ref_paths.length} kayıt · {new Date(voice.profile.created_at).toLocaleString("tr-TR")}
            {testPending && <div style={{ color: "var(--warn)", marginTop: 4 }}>⏳ Deneme sesi hazırlanıyor… (worker kuyruğunda)</div>}
            {voice.test?.status === "failed" && <div style={{ color: "var(--bad)", marginTop: 4 }}>⚠ Deneme başarısız: {voice.test.error?.slice(0, 300)}</div>}
            {testUrl && (
              <div style={{ marginTop: 8 }}>
                <div className="small">Klon sesinle deneme:</div>
                <audio controls src={testUrl} style={{ width: "100%" }} />
                <div className="small muted">Beğenmezsen aşağıdan yeniden kaydedip profili güncelle.</div>
              </div>
            )}
          </div>
        )}

        {SAMPLES.map((t, i) => (
          <div key={i} className="card" style={{ background: "var(--bg)", marginTop: 10 }}>
            <div className="small muted">Metin {i + 1}/3 {samples[i] && "· ✓ kaydedildi"}</div>
            <div className="prompter" style={{ fontSize: 17 }}>{t}</div>
            <Recorder compact target={{ kind: "sample" }} existingPath={samples[i]}
              onSaved={(path) => setSamples((s) => s.map((x, j) => (j === i ? path : x)))} />
          </div>
        ))}

        <label className="inline small" style={{ margin: "10px 0" }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          Bu kayıtlardaki ses bana ait ve videolarımda kullanılmasına izin veriyorum.
        </label>
        <div>
          <button className="primary big" disabled={busy || !consent || recorded < 2} onClick={saveProfile}>
            {busy ? "Kaydediliyor…" : voice?.profile ? `Ses profilini güncelle (${recorded}/3)` : `Ses profilini kaydet (${recorded}/3)`}
          </button>
          {recorded < 2 && <span className="small muted"> En az 2 metni kaydet.</span>}
        </div>
      </section>

      {/* ── Kanallar ── */}
      {channels.map((c) => {
        const s = (c.settings ?? {}) as Record<string, unknown>;
        const yt = status?.youtube.find((y) => y.channel_id === c.id);
        return (
          <section key={c.id} className="card step">
            <h2>
              {c.name}
              {s.autopilot === false ? <span className="badge">pilot kapalı</span> : <span className="badge verified">pilot açık</span>}
            </h2>
            <div className="bar">
              <label className="inline small">
                <input type="checkbox" defaultChecked={s.autopilot !== false}
                  onChange={(e) => save(c, { settings: { autopilot: e.target.checked } })} />
                Otomatik pilot
              </label>
              <label className="inline small">Günde video
                <input type="number" min={0} max={5} defaultValue={Number(s.daily_videos ?? 1)} style={{ width: 56 }}
                  onBlur={(e) => save(c, { settings: { daily_videos: Number(e.target.value) } })} />
              </label>
              <label className="inline small">Süre (dk)
                <input type="number" min={1} max={30} defaultValue={c.target_length_min} style={{ width: 56 }}
                  onBlur={(e) => save(c, { target_length_min: Number(e.target.value) })} />
              </label>
            </div>
            <label className="small" style={{ display: "block", marginTop: 8 }}>Kanal talimatı (ajanlar buna göre konu seçer ve yazar)
              <textarea rows={4} defaultValue={String(s.guidance ?? "")}
                onBlur={(e) => e.target.value !== String(s.guidance ?? "") && save(c, { settings: { guidance: e.target.value } })} />
            </label>
            <details style={{ marginTop: 8 }}>
              <summary className="small muted">Ton, kitle, yasaklar, kaynaklar, YouTube</summary>
              <div className="grid2" style={{ marginTop: 8 }}>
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
              <div className="bar" style={{ marginTop: 8 }}>
                <label className="inline small">YouTube kategori
                  <select defaultValue={String(s.youtube_category_id ?? "22")}
                    onChange={(e) => save(c, { settings: { youtube_category_id: e.target.value } })}>
                    <option value="17">Spor</option>
                    <option value="25">Haber ve Politika</option>
                    <option value="24">Eğlence</option>
                    <option value="27">Eğitim</option>
                    <option value="22">Kişiler ve Bloglar</option>
                  </select>
                </label>
                {yt && <span className="badge verified">YouTube: {yt.youtube_title ?? "bağlı"}</span>}
                <a href={status?.env.google_oauth ? `/api/youtube/connect?channel_id=${c.id}` : undefined}>
                  <button disabled={!status?.env.google_oauth} title={!status?.env.google_oauth ? "GOOGLE_CLIENT_ID/SECRET eksik" : ""}>
                    {yt ? "Başka hesap bağla" : "YouTube bağla"}
                  </button>
                </a>
              </div>
            </details>
          </section>
        );
      })}
    </main>
  );
}
