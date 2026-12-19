"use client";

import { useCallback, useEffect, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, mediaUrl, post } from "@/components/api";
import { IconCheck, IconChevronDown, IconMic } from "@/components/Icons";
import { NotifyButton } from "@/components/Notify";
import { SetupChecklist, useStatus } from "@/components/Setup";
import { chColor, useToast } from "@/components/ui";
import type { Channel } from "@/lib/types";

// Ses profili için okunacak metinler: Türkçedeki seslerin çoğunu kapsar, farklı tonlar içerir.
const SAMPLES = [
  "Merhaba, ben bu kanalın sesiyim. Bugün size pek bilinmeyen bir hikâyeyi anlatacağım. Hazırsanız başlayalım, çünkü bu hikâyenin sonu tahmin ettiğinizden çok daha şaşırtıcı.",
  "Maçın seksen yedinci dakikasıydı. Skor bir bir, tribünler nefesini tutmuştu. Top ceza sahasına yükseldi ve o an, sezonun kaderini değiştiren bir kafa vuruşu geldi. Peki bu nasıl mümkün oldu?",
  "Bin dokuz yüz yetmiş üç yılında, küçük bir köyde garip bir olay yaşandı. Kayıtlar eksik, tanıklar çelişkili. Ama elimizdeki belgeler bize bazı ipuçları veriyor. Şimdi bunlara tek tek bakalım.",
];

interface VoiceState {
  profile: { ref_paths: string[]; created_at: string; test_path?: string } | null;
  test: { status: string; error: string | null } | null;
}

export default function Settings() {
  const toast = useToast();
  const { status, reload: reloadStatus } = useStatus();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [testUrl, setTestUrl] = useState("");
  const [samples, setSamples] = useState<(string | null)[]>([null, null, null]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadVoice = useCallback(async () => {
    const v = await api<VoiceState>("/api/voice/profile");
    setVoice(v);
    if (v.profile?.test_path) setTestUrl(await mediaUrl(v.profile.test_path).catch(() => ""));
  }, []);
  const loadChannels = useCallback(() => api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels)), []);

  useEffect(() => {
    loadChannels().catch((e) => toast(e.message, true));
    loadVoice().catch(() => {});
  }, [loadChannels, loadVoice, toast]);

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
      toast("Ses profili kaydedildi; deneme sesi hazırlanıyor");
      setSamples([null, null, null]);
      await loadVoice();
      reloadStatus();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const save = async (c: Channel, patch: Record<string, unknown>) => {
    try {
      await api(`/api/channels/${c.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await loadChannels();
      toast(`${c.name} kaydedildi`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const recorded = samples.filter(Boolean).length;

  return (
    <>
      <h1>Ayarlar</h1>
      <p className="small muted" style={{ margin: "4px 0 18px" }}>Kanallar, sesin, bildirimler ve bağlantılar.</p>

      <div className="grid2" style={{ alignItems: "start" }}>
        <div className="stack" style={{ gap: 12 }}>
          <section className="card">
            <h2>Bildirimler</h2>
            <p className="small muted" style={{ margin: "6px 0 12px" }}>
              Bir videoya “Bugün yükleyeceğim” dersen akşam 19.00'da (17.00'den sonra işaretlersen 1 saat sonra) bu cihaza hatırlatma gelir; yüklemediysen ertesi sabah bir kez daha.
            </p>
            <NotifyButton block />
          </section>
          <SetupChecklist status={status} />
        </div>

        <section className="card" id="ses">
          <div className="row">
            <IconMic width={18} height={18} />
            <h2 className="grow">Ses profili</h2>
            <span className={`pill ${voice?.profile ? "ok" : "warn"}`}>{voice?.profile ? "Kayıtlı" : "Yok"}</span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 12px" }}>
            Bütün videolar bu kayıtlardan çıkarılan senin sesinle seslendirilir. Sesini değiştirmek istersen metinleri yeniden oku.
            Sessiz bir oda ve telefon mikrofonu yeterli.
          </p>
          {voice?.profile && (
            <div className="card" style={{ background: "var(--bg-2)", marginBottom: 12 }}>
              <div className="small muted">{voice.profile.ref_paths.length} kayıt · {new Date(voice.profile.created_at).toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" })}</div>
              {testPending && <div className="small" style={{ color: "var(--warn)", marginTop: 4 }}>Deneme sesi hazırlanıyor…</div>}
              {voice.test?.status === "failed" && <div className="small err-text" style={{ marginTop: 4 }}>Deneme başarısız: {voice.test.error?.slice(0, 200)}</div>}
              {testUrl && <><div className="small" style={{ marginTop: 8 }}>Klon sesinle deneme</div><audio controls src={testUrl} style={{ width: "100%", marginTop: 4 }} /></>}
            </div>
          )}
          <details className="fold">
            <summary>{voice?.profile ? "Sesi yeniden kaydet" : "Sesini kaydet"}<IconChevronDown className="chev" /></summary>
            <div className="inner stack">
              {SAMPLES.map((t, i) => (
                <div key={i}>
                  <div className="row xs muted" style={{ marginBottom: 6 }}>Metin {i + 1}/3{samples[i] && <span className="pill ok" style={{ height: 20 }}><IconCheck width={12} height={12} />kaydedildi</span>}</div>
                  <div className="prompter">{t}</div>
                  <Recorder compact target={{ kind: "sample" }} existingPath={samples[i]}
                    onSaved={(path) => setSamples((s) => s.map((x, j) => (j === i ? path : x)))} />
                </div>
              ))}
              <label className="row small" style={{ alignItems: "flex-start", gap: 10 }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3 }} />
                Bu kayıtlardaki ses bana ait ve videolarımda kullanılmasına izin veriyorum.
              </label>
              <button className="btn primary block" disabled={busy || !consent || recorded < 2} onClick={saveProfile}>
                {busy ? "Kaydediliyor…" : `Ses profilini ${voice?.profile ? "güncelle" : "kaydet"} · ${recorded}/3`}
              </button>
              {recorded < 2 && <div className="xs muted">En az 2 metni kaydet.</div>}
            </div>
          </details>
        </section>
      </div>

      <section className="section">
        <div className="section-head"><h2>Kanallar</h2></div>
        <div className="grid2">
          {channels.map((c) => <ChannelCard key={c.id} c={c} save={save} />)}
        </div>
      </section>
    </>
  );
}

function ChannelCard({ c, save }: { c: Channel; save: (c: Channel, patch: Record<string, unknown>) => Promise<void> }) {
  const s = (c.settings ?? {}) as Record<string, unknown>;
  const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  return (
    <section className="card stack" style={{ ["--ch" as string]: chColor(c.slug), margin: 0 }}>
      <div className="ch-head">
        <i />
        <h3 className="grow">{c.name}</h3>
        <label className="toggle" title="Otomatik pilot">
          <input type="checkbox" defaultChecked={s.autopilot !== false} aria-label={`${c.name} otomatik pilot`}
            onChange={(e) => save(c, { settings: { autopilot: e.target.checked } })} />
          <span />
        </label>
      </div>
      <div className="xs muted" style={{ marginTop: -6 }}>Otomatik pilot {s.autopilot === false ? "kapalı" : "açık"}</div>
      <div className="row">
        <label className="field grow">Günde video
          <input type="number" inputMode="numeric" min={0} max={5} defaultValue={Number(s.daily_videos ?? 1)}
            onBlur={(e) => save(c, { settings: { daily_videos: Number(e.target.value) } })} />
        </label>
        <label className="field grow">Süre (dk)
          <input type="number" inputMode="numeric" min={1} max={30} defaultValue={c.target_length_min}
            onBlur={(e) => save(c, { target_length_min: Number(e.target.value) })} />
        </label>
      </div>
      <label className="field">Kanal talimatı
        <textarea rows={4} defaultValue={String(s.guidance ?? "")} placeholder="Ajanlar konuyu buna göre seçer ve yazar"
          onBlur={(e) => e.target.value !== String(s.guidance ?? "") && save(c, { settings: { guidance: e.target.value } })} />
      </label>
      <details className="fold" style={{ background: "var(--bg-2)" }}>
        <summary className="small">Ton, kitle, yasaklar, kaynaklar<IconChevronDown className="chev" /></summary>
        <div className="inner stack">
          <label className="field">Ton<textarea rows={2} defaultValue={c.tone ?? ""} onBlur={(e) => e.target.value !== (c.tone ?? "") && save(c, { tone: e.target.value })} /></label>
          <label className="field">Hedef kitle<textarea rows={2} defaultValue={c.audience ?? ""} onBlur={(e) => e.target.value !== (c.audience ?? "") && save(c, { audience: e.target.value })} /></label>
          <label className="field">Yasak konular (virgülle)<textarea rows={2} defaultValue={c.banned_topics.join(", ")} onBlur={(e) => save(c, { banned_topics: list(e.target.value) })} /></label>
          <label className="field">Öncelikli kaynaklar (virgülle)<textarea rows={2} defaultValue={c.preferred_sources.join(", ")} onBlur={(e) => save(c, { preferred_sources: list(e.target.value) })} /></label>
        </div>
      </details>
    </section>
  );
}
