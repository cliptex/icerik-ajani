"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, mediaUrl, post } from "@/components/api";
import type { Channel, FullScript, RenderJob, Risk, Seo, Short, Topic, VoiceTake } from "@/lib/types";

interface QueueItem {
  id: string;
  render_job_id: string | null;
  platform: string;
  title: string;
  description: string;
  tags: string[];
  status: string;
  privacy: string;
  scheduled_at: string | null;
  youtube_video_id: string | null;
  error: string | null;
}

interface Workspace {
  script: FullScript;
  topic: Topic;
  channel: Channel;
  takes: VoiceTake[];
  shorts: Short[];
  jobs: RenderJob[];
  queue: QueueItem[];
  youtube: { youtube_title: string } | null;
  capabilities: { tts: boolean; youtube_oauth: boolean; youtube_upload: boolean; voice_profile: boolean };
}

const JOB_TR = { queued: "kuyrukta", rendering: "hazırlanıyor", done: "hazır", failed: "hata" } as const;

export default function ScriptWorkspace() {
  const params = useParams<{ id: string }>();
  const [ws, setWs] = useState<Workspace | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);

  const notify = (msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), err ? 9000 : 3500);
  };

  const load = useCallback(async () => {
    setWs(await api<Workspace>(`/api/scripts/${params.id}`));
  }, [params.id]);

  useEffect(() => {
    load().catch((e) => notify(e.message, true));
  }, [load]);

  // Render sürerken 15 sn'de bir yenile
  const pending = ws?.jobs.some((j) => j.status === "queued" || j.status === "rendering");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => load().catch(() => {}), 15000);
    return () => clearInterval(t);
  }, [pending, load]);

  const run = (key: string, fn: () => Promise<unknown>, okMsg?: string) => async () => {
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      await fn();
      if (okMsg) notify(okMsg);
      await load();
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const parts = useMemo(() => {
    if (!ws) return [];
    const s = ws.script;
    return [
      ...(s.hook ? [{ idx: -1, heading: "Giriş (hook)", text: s.hook }] : []),
      ...s.sections.map((x, i) => ({ idx: i, heading: `${i + 1}. ${x.heading}`, text: x.text, visual: x.visual_notes })),
    ];
  }, [ws]);

  if (!ws) return <main className="muted">Yükleniyor…</main>;
  const { script, takes, shorts, jobs, queue, capabilities } = ws;
  const takeOf = (idx: number) => takes.find((t) => t.section_index === idx);
  const recorded = parts.filter((p) => takeOf(p.idx)).length;
  const seo = script.seo as Partial<Seo>;
  const risk = script.risk as Partial<Risk>;
  const longJobs = jobs.filter((j) => j.kind === "long");
  const voiceJob = jobs.find((j) => j.kind === "voice");
  const voicePending = voiceJob && (voiceJob.status === "queued" || voiceJob.status === "rendering");
  const SRC_TR: Record<string, string> = { recorded: "senin kaydın", clone: "senin sesin (klon)", tts: "ElevenLabs" };

  return (
    <main>
      <div className="small muted">
        <Link href="/">← Konular</Link> · {ws.channel.name} · v{script.version}
      </div>
      <h1 style={{ marginTop: 6 }}>{script.title}</h1>

      {/* 1. Görsel plan */}
      <section className="card step">
        <h2>
          1 · Görsel plan
          {script.visual_plan?.length ? <span className="badge verified">hazır</span> : <span className="badge pending">yok</span>}
          <span className="actions">
            <button disabled={busy.visuals} onClick={run("visuals", () => post("/api/agents/visuals", { script_id: script.id }), "Görsel plan hazır")}>
              {busy.visuals ? "Planlanıyor…" : script.visual_plan?.length ? "Yeniden planla" : "Planla"}
            </button>
          </span>
        </h2>
        <div className="small muted">Her bölüm için stok video arama terimleri (Pexels) ve ekrana basılacak vurgular.</div>
      </section>

      {/* 2. Ses */}
      <section className="card step">
        <h2>
          2 · Ses kaydı <span className="badge">{recorded}/{parts.length}</span>
          <span className="actions">
            {capabilities.voice_profile && (recorded < parts.length || shorts.some((x) => !x.audio_path)) && (
              <button
                className="primary"
                disabled={busy.voice || !!voicePending}
                onClick={run("voice", () => post(`/api/scripts/${script.id}/voice`), "Seslendirme kuyruğa eklendi")}
                title="Kaydetmediğin bölümleri ve shorts'ları senin ses profilinle seslendirir"
              >
                {voicePending ? "Seslendiriliyor…" : "🎙 Eksikleri sesimle seslendir"}
              </button>
            )}
            {capabilities.tts && recorded < parts.length && (
              <button disabled={busy.tts} onClick={run("tts", () => post(`/api/scripts/${script.id}/tts`), "ElevenLabs ile okundu")}>
                {busy.tts ? "Okunuyor…" : "ElevenLabs ile oku"}
              </button>
            )}
          </span>
        </h2>
        {!capabilities.voice_profile && (
          <div className="step-status">
            💡 <Link href="/settings#ses">Ayarlar → Ses profili</Link>'nden bir kez sesini kaydedersen bu bölümler otomatik olarak senin sesinle seslendirilir.
          </div>
        )}
        {voiceJob && (
          <div className="step-status">
            {voicePending && <>⏳ Senin sesinle seslendiriliyor (worker). Bu sayfa kendiliğinden yenilenir.</>}
            {voiceJob.status === "failed" && <span style={{ color: "var(--bad)" }}>⚠ Seslendirme başarısız: {voiceJob.error?.slice(0, 300)}</span>}
            {voiceJob.status === "done" && <>✓ Son seslendirme tamamlandı.</>}
          </div>
        )}
        <div className="small muted" style={{ marginBottom: 8 }}>
          Metni okuyup bölüm bölüm kaydet. Sessiz bir ortam ve kulaklık mikrofonu yeterli. Baştaki/sondaki sessizlik otomatik kırpılır.
        </div>
        {parts.map((p) => {
          const t = takeOf(p.idx);
          const vp = script.visual_plan?.find((v) => v.index === p.idx);
          return (
            <div key={p.idx} className="card" style={{ background: "var(--bg)" }}>
              <div className="row">
                <strong>{p.heading}</strong>
                <span>
                  {t ? (
                    <span className={`badge ${t.source === "recorded" ? "verified" : "approved"}`}>
                      {SRC_TR[t.source] ?? t.source}
                      {t.duration_sec ? ` · ${Math.round(Number(t.duration_sec))} sn` : ""}
                    </span>
                  ) : (
                    <span className="badge pending">kayıt yok</span>
                  )}
                </span>
              </div>
              <div className="prompter" style={{ marginTop: 8 }}>{p.text}</div>
              {vp && (
                <div className="small muted" style={{ marginTop: 6 }}>
                  🎬 {vp.queries.map((q) => <span key={q} className="chip">{q}</span>)}
                  {vp.on_screen_text && <> · ekranda: <b>{vp.on_screen_text}</b></>}
                </div>
              )}
              <Recorder
                target={{ kind: "take", script_id: script.id, section_index: p.idx }}
                existingPath={t?.audio_path}
                onSaved={async (path, duration_sec) => {
                  await post(`/api/scripts/${script.id}/takes`, { section_index: p.idx, path, duration_sec });
                  notify("Kayıt kaydedildi");
                  await load();
                }}
              />
            </div>
          );
        })}
      </section>

      {/* 3. SEO */}
      <section className="card step">
        <h2>
          3 · SEO {seo.titles?.length ? <span className="badge verified">hazır</span> : <span className="badge pending">yok</span>}
          <span className="actions">
            <button disabled={busy.seo} onClick={run("seo", () => post("/api/agents/seo", { script_id: script.id }), "SEO hazır")}>
              {busy.seo ? "Hazırlanıyor…" : seo.titles?.length ? "Yeniden üret" : "Üret"}
            </button>
          </span>
        </h2>
        {seo.titles?.length ? (
          <>
            {seo.titles.map((t, i) => <div key={i}>{i === 0 ? "★ " : "· "}{t}</div>)}
            {seo.thumbnail_text && <div className="small" style={{ marginTop: 6 }}>Kapak yazısı: <b>{seo.thumbnail_text}</b></div>}
            {(seo as { lint?: string[] }).lint?.map((l) => <div key={l} className="small" style={{ color: "var(--warn, #b26a00)" }}>⚠ {l}</div>)}
            {seo.chapters?.length ? <div className="small" style={{ marginTop: 4 }}>Bölümler: {seo.chapters.map((c) => `${c.time} ${c.label}`).join(" · ")}</div> : null}
            <details style={{ marginTop: 6 }}>
              <summary className="small">Açıklama ve etiketler</summary>
              <pre className="script">{seo.description}</pre>
              <div>{seo.tags?.map((t) => <span key={t} className="chip">{t}</span>)}</div>
            </details>
          </>
        ) : null}
      </section>

      {/* 4. Shorts */}
      <section className="card step">
        <h2>
          4 · Shorts <span className="badge">{shorts.length}</span>
          <span className="actions">
            <button disabled={busy.shorts} onClick={run("shorts", () => post("/api/agents/shorts", { script_id: script.id, count: 3 }), "Shorts üretildi")}>
              {busy.shorts ? "Üretiliyor…" : shorts.length ? "3 short daha üret" : "3 short üret"}
            </button>
          </span>
        </h2>
        <div className="grid2">
          {shorts.map((s) => {
            const sj = jobs.filter((j) => j.short_id === s.id);
            const sseo = s.seo as Partial<Seo>;
            return (
              <div key={s.id} className="card" style={{ background: "var(--bg)", marginBottom: 0 }}>
                <div className="title">{s.title}</div>
                <div className="small muted">~{s.duration_sec} sn {s.audio_source && `· ${SRC_TR[s.audio_source] ?? s.audio_source}`}</div>
                <div className="prompter" style={{ fontSize: 16, marginTop: 6 }}>{s.text}</div>
                <Recorder
                  compact
                  target={{ kind: "short", short_id: s.id }}
                  existingPath={s.audio_path}
                  onSaved={async (path, duration_sec) => {
                    await post(`/api/shorts/${s.id}/audio`, { path, duration_sec });
                    await load();
                  }}
                />
                <div className="actions" style={{ marginTop: 8 }}>
                  {capabilities.tts && !s.audio_path && (
                    <button disabled={busy[`tts-${s.id}`]} onClick={run(`tts-${s.id}`, () => post(`/api/shorts/${s.id}/tts`), "ElevenLabs ile okundu")}>ElevenLabs</button>
                  )}
                  <button disabled={busy[`seo-${s.id}`]} onClick={run(`seo-${s.id}`, () => post("/api/agents/seo", { short_id: s.id }), "Short SEO hazır")}>
                    {sseo.titles?.length ? "SEO ✓" : "SEO"}
                  </button>
                  <button
                    className="primary"
                    disabled={!s.audio_path || busy[`r-${s.id}`]}
                    onClick={run(`r-${s.id}`, () => post("/api/render", { kind: "short", short_id: s.id }), "Render kuyruğa eklendi")}
                  >
                    Video oluştur
                  </button>
                </div>
                {sj.map((j) => (
                  <JobView key={j.id} job={j} queue={queue} capabilities={capabilities} hasRisk={!!risk.risk_level} hasSeo={!!sseo.titles?.length} onChange={load} notify={notify} />
                ))}
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. Risk */}
      <section className="card step">
        <h2>
          5 · Risk kontrolü
          {risk.risk_level && <span className={`badge ${risk.risk_level === "low" ? "verified" : risk.risk_level === "medium" ? "disputed" : "false"}`}>{risk.risk_level}</span>}
          {risk.risk_level && <span className={`badge ${risk.monetization_ok ? "verified" : "false"}`}>{risk.monetization_ok ? "reklama uygun" : "reklam riski"}</span>}
          <span className="actions">
            <button disabled={busy.risk} onClick={run("risk", () => post("/api/agents/risk", { script_id: script.id }), "Risk kontrolü bitti")}>
              {busy.risk ? "Kontrol ediliyor…" : "Kontrol et"}
            </button>
          </span>
        </h2>
        <div className="small muted">SEO ve shorts hazır olduktan sonra çalıştır; hepsini birlikte kontrol eder. "high" çıkarsa yayın engellenir.</div>
        {risk.summary && <div style={{ marginTop: 6 }}>{risk.summary}</div>}
        {risk.issues?.map((i, n) => (
          <div key={n} className="claim">
            <span className={`badge ${i.severity === "high" ? "false" : "disputed"}`}>{i.type} · {i.severity}</span>
            {i.where && <span className="muted small">{i.where}</span>}
            {i.excerpt && <div className="small">“{i.excerpt}”</div>}
            {i.fix && <div className="small muted">Öneri: {i.fix}</div>}
          </div>
        ))}
      </section>

      {/* 6. Video */}
      <section className="card step">
        <h2>
          6 · Uzun video
          <span className="actions">
            <button
              className="primary"
              disabled={busy.render || recorded < parts.length || !script.visual_plan?.length}
              title={recorded < parts.length ? "Önce tüm bölümleri kaydet" : !script.visual_plan?.length ? "Önce görsel planı oluştur" : ""}
              onClick={run("render", () => post("/api/render", { kind: "long", script_id: script.id }), "Render kuyruğa eklendi")}
            >
              Video oluştur
            </button>
          </span>
        </h2>
        <div className="small muted">
          Render GitHub Actions'ta yapılır (birkaç dakika–15 dk). Bu sayfa durumu kendisi günceller.
        </div>
        {longJobs.map((j) => (
          <JobView key={j.id} job={j} queue={queue} capabilities={capabilities} hasRisk={!!risk.risk_level} hasSeo={!!seo.titles?.length} onChange={load} notify={notify} />
        ))}
      </section>

      {toast && <div className={`toast ${toast.err ? "err" : ""}`}>{toast.msg}</div>}
    </main>
  );
}

function JobView({
  job, queue, capabilities, hasRisk, hasSeo, onChange, notify,
}: {
  job: RenderJob;
  queue: QueueItem[];
  capabilities: Workspace["capabilities"];
  hasRisk: boolean;
  hasSeo: boolean;
  onChange: () => Promise<void>;
  notify: (m: string, e?: boolean) => void;
}) {
  const [video, setVideo] = useState("");
  const [thumb, setThumb] = useState("");
  const [privacy, setPrivacy] = useState("private");
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const items = queue.filter((q) => q.render_job_id === job.id);

  useEffect(() => {
    if (job.video_path) mediaUrl(job.video_path).then(setVideo).catch(() => {});
    if (job.thumbnail_path) mediaUrl(job.thumbnail_path).then(setThumb).catch(() => {});
  }, [job.video_path, job.thumbnail_path]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try { await fn(); notify(msg); await onChange(); }
    catch (e) { notify((e as Error).message, true); }
    finally { setBusy(false); }
  };

  return (
    <div className="detail">
      <span className={`badge ${job.status === "done" ? "verified" : job.status === "failed" ? "false" : "pending"}`}>{JOB_TR[job.status]}</span>
      <span className="small muted">{new Date(job.created_at).toLocaleString("tr-TR")}</span>
      {job.error && <div className="small" style={{ color: "var(--bad)" }}>{job.error.slice(0, 400)}</div>}

      {job.status === "done" && video && (
        <>
          <video className="preview" controls src={video} poster={thumb || undefined} preload="metadata" style={{ marginTop: 8 }} />
          <div className="actions" style={{ marginTop: 6 }}>
            <a href="#" onClick={async (e) => { e.preventDefault(); window.open(await mediaUrl(job.video_path!, `video-${job.id.slice(0, 8)}.mp4`)); }}>⬇ Videoyu indir</a>
            {thumb && <a href="#" onClick={async (e) => { e.preventDefault(); window.open(await mediaUrl(job.thumbnail_path!, `kapak-${job.id.slice(0, 8)}.jpg`)); }}>⬇ Kapak</a>}
          </div>

          {items.map((q) => (
            <div key={q.id} className="claim">
              <span className={`badge ${q.status === "published" ? "verified" : q.status === "failed" ? "false" : "pending"}`}>{q.status}</span>
              <b>{q.title}</b>
              {q.youtube_video_id && <> · <a href={`https://youtu.be/${q.youtube_video_id}`} target="_blank" rel="noreferrer">YouTube'da aç</a></>}
              {q.error && <div className="small" style={{ color: "var(--bad)" }}>{q.error.slice(0, 300)}</div>}
              {q.status === "queued" && !capabilities.youtube_upload && (
                <div className="small" style={{ marginTop: 6 }}>
                  Otomatik yükleme kapalı. Videoyu indirip YouTube Studio'dan yükle, başlık/açıklama/etiketleri buradan kopyala:
                  <div className="actions" style={{ marginTop: 4 }}>
                    <button onClick={() => navigator.clipboard.writeText(q.title)}>Başlık</button>
                    <button onClick={() => navigator.clipboard.writeText(q.description)}>Açıklama</button>
                    <button onClick={() => navigator.clipboard.writeText(q.tags.join(", "))}>Etiketler</button>
                    <button className="ok" disabled={busy} onClick={() => {
                      const id = prompt("YouTube video linki veya ID (opsiyonel):") || "";
                      const vid = id.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1] || (id.length === 11 ? id : undefined);
                      act(() => api(`/api/publish/${q.id}`, { method: "PATCH", body: JSON.stringify({ action: "mark_published", youtube_video_id: vid }) }), "Yayınlandı olarak işaretlendi");
                    }}>Yüklendi ✓</button>
                  </div>
                </div>
              )}
              {q.status === "failed" && (
                <button disabled={busy} onClick={() => act(() => api(`/api/publish/${q.id}`, { method: "PATCH", body: JSON.stringify({ action: "retry" }) }), "Tekrar kuyruğa alındı")}>Tekrar dene</button>
              )}
            </div>
          ))}

          {!items.some((q) => q.status !== "cancelled" && q.status !== "failed") && (
            <div className="bar" style={{ marginTop: 8 }}>
              <select value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
                <option value="private">Özel</option>
                <option value="unlisted">Liste dışı</option>
                <option value="public">Herkese açık</option>
              </select>
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} title="Zamanlı yayın (opsiyonel)" />
              <button
                className="primary"
                disabled={busy || !hasRisk || !hasSeo}
                title={!hasSeo ? "Önce SEO" : !hasRisk ? "Önce risk kontrolü" : ""}
                onClick={() => act(() => post("/api/publish", {
                  render_job_id: job.id, privacy,
                  ...(when ? { scheduled_at: new Date(when).toISOString() } : {}),
                }), capabilities.youtube_upload ? "Yayın kuyruğuna eklendi, worker yükleyecek" : "Kuyruğa eklendi")}
              >
                Yayın kuyruğuna ekle
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
