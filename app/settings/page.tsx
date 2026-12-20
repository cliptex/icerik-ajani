"use client";

import { useCallback, useEffect, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, mediaUrl, post, uploadSigned } from "@/components/api";
import { IconCheck, IconChevronDown, IconMic, IconUpload, IconX } from "@/components/Icons";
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
  const [uploads, setUploads] = useState<{ path: string; name: string; url: string }[]>([]);
  const [uploading, setUploading] = useState(false);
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
      await post("/api/voice/profile", { paths: [...uploads.map((u) => u.path), ...samples.filter(Boolean)].slice(0, 6), consent: true });
      toast("Ses profili kaydedildi; deneme sesi hazırlanıyor");
      setSamples([null, null, null]);
      setUploads([]);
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
  const total = recorded + uploads.length;
  const canSave = uploads.length > 0 ? total >= 1 : recorded >= 2;

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(files).slice(0, 6 - total)) {
        if (!f.type.startsWith("audio/") && !/\.(mp3|wav|m4a|ogg|flac|webm|aac)$/i.test(f.name)) throw new Error(`${f.name}: ses dosyası değil`);
        if (f.size > 45 * 1024 * 1024) throw new Error(`${f.name}: 45 MB'den büyük`);
        const type = f.type || (f.name.toLowerCase().endsWith(".wav") ? "audio/wav" : f.name.toLowerCase().endsWith(".m4a") ? "audio/mp4" : "audio/mpeg");
        const path = await uploadSigned({ kind: "sample" }, new Blob([f], { type }));
        setUploads((u) => [...u, { path, name: f.name, url: URL.createObjectURL(f) }]);
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setUploading(false);
    }
  };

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
          <details className="fold" open={uploads.length > 0}>
            <summary>{voice?.profile ? "Sesi değiştir" : "Sesini ekle"}<IconChevronDown className="chev" /></summary>
            <div className="inner stack">
              <div className="card stack" style={{ background: "var(--bg-2)", margin: 0, gap: 10 }}>
                <div className="row"><IconUpload width={18} height={18} /><h3 className="grow">Dosyadan yükle</h3><span className="xs muted">önerilen</span></div>
                <div className="small muted">
                  Mikrofonla başka bir uygulamada kaydettiğin sesi yükle (mp3, wav, m4a, ogg, flac). En iyisi 15–30 saniyelik, müziksiz,
                  yankısız, tek kişinin konuştuğu kayıt. Uzun dosyada ilk temiz 20 saniye kullanılır.
                </div>
                <label className="btn block" style={{ cursor: uploading || total >= 6 ? "default" : "pointer", opacity: uploading || total >= 6 ? 0.5 : 1 }}>
                  <IconUpload />{uploading ? "Yükleniyor…" : "Ses dosyası seç"}
                  <input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac" multiple hidden disabled={uploading || total >= 6}
                    onChange={(e) => { uploadFiles(e.target.files); e.target.value = ""; }} />
                </label>
                {uploads.map((u) => (
                  <div key={u.path} className="stack" style={{ gap: 4 }}>
                    <div className="row small"><IconCheck width={15} height={15} style={{ color: "var(--ok)" }} /><span className="grow ellipsis">{u.name}</span>
                      <button className="btn sm icon ghost" aria-label="Kaldır" onClick={() => setUploads((x) => x.filter((y) => y.path !== u.path))}><IconX /></button>
                    </div>
                    <audio controls src={u.url} style={{ width: "100%", height: 36 }} />
                  </div>
                ))}
              </div>
              <div className="eyebrow" style={{ marginTop: 4 }}>ya da burada oku ve kaydet</div>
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
                Bu kayıtlardaki ses bana ait (ya da sahibinden izin aldım) ve videolarımda kullanılmasına izin veriyorum.
              </label>
              <button className="btn primary block" disabled={busy || uploading || !consent || !canSave} onClick={saveProfile}>
                {busy ? "Kaydediliyor…" : `Ses profilini ${voice?.profile ? "güncelle" : "kaydet"} · ${total} kayıt`}
              </button>
              {!canSave && <div className="xs muted">Bir ses dosyası yükle ya da en az 2 metni kaydet.</div>}
              {voice?.profile && <div className="xs muted">Kaydedince yeni ses bundan sonraki seslendirmelerde kullanılır; hazır videolar değişmez.</div>}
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
      <label className="field">Üretim biçimi
        <select defaultValue={s.format === "shorts" ? "shorts" : "both"} onChange={(e) => save(c, { settings: { format: e.target.value } })}>
          <option value="shorts">Sadece short (dikey)</option>
          <option value="both">Uzun video + short</option>
        </select>
      </label>
      <div className="row">
        <label className="field grow">Konu başına short
          <input type="number" inputMode="numeric" min={1} max={5} defaultValue={Number(s.shorts_per_video ?? (s.format === "shorts" ? 3 : 1))}
            onBlur={(e) => save(c, { settings: { shorts_per_video: Number(e.target.value) } })} />
        </label>
      </div>
      <div className="row">
        <label className="field grow">Günde konu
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
