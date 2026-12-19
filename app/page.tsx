"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/api";
import { AgentsBoard, NotifyButton } from "@/components/Agents";
import { SetupChecklist, useStatus } from "@/components/Setup";
import type { Channel, Claim, Script, Topic, TopicStatus } from "@/lib/types";

type TabKey = TopicStatus | "all";

const TABS: { key: TabKey; label: string }[] = [
  { key: "ready", label: "✅ Hazır" },
  { key: "scripted", label: "⚙️ Hazırlanıyor" },
  { key: "pending", label: "Aday" },
  { key: "published", label: "Yayında" },
  { key: "rejected", label: "Elenen" },
  { key: "all", label: "Tümü" },
];

const STATUS_TR: Record<string, string> = {
  pending: "aday", approved: "onaylı", rejected: "elendi",
  verified: "doğrulandı", scripted: "hazırlanıyor", ready: "hazır", published: "yayında",
  disputed: "tartışmalı", false: "yanlış", unverifiable: "doğrulanamadı",
};

type LogEntry = { idle: boolean; action: string; detail?: string; channel?: string; error?: string; at?: string };

const fmtLog = (r: LogEntry) =>
  `${r.at ? new Date(r.at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) + "  " : ""}` +
  `${r.error ? "⚠" : r.idle ? "■" : "✓"} ${r.channel ? `[${r.channel}] ` : ""}${r.action}` +
  `${r.detail ? ` — ${r.detail}` : ""}${r.error ? ` — ${r.error}` : ""}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function Panel() {
  const { status } = useStatus();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("all");
  const [tab, setTab] = useState<TabKey>("ready");
  const [topics, setTopics] = useState<Topic[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [auto, setAuto] = useState<{ running: boolean; current: string | null; log: LogEntry[] }>({ running: false, current: null, log: [] });
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState("");

  const notify = (msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), err ? 8000 : 3500);
  };

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [key]: true }));
    try { await fn(); } catch (e) { notify((e as Error).message, true); }
    finally { setBusy((b) => ({ ...b, [key]: false })); }
  };

  useEffect(() => {
    api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels)).catch((e) => notify(e.message, true));
  }, []);

  const load = useCallback(async () => {
    const r = await api<{ topics: Topic[]; counts: Record<string, number> }>(
      `/api/topics?channel_id=${channelId}&status=${tab === "scripted" ? "all" : tab}`
    );
    setTopics(r.topics);
    setCounts(r.counts);
  }, [channelId, tab]);

  useEffect(() => { load().catch((e) => notify(e.message, true)); }, [load]);

  /* ── otomatik pilot ── */
  const pollStatus = useCallback(async () => {
    const st = await api<{ running: boolean; current: string | null; log: LogEntry[] }>("/api/autopilot/status");
    setAuto((a) => ({ ...a, current: st.current, log: st.log.slice(-20) }));
    return st;
  }, []);

  useEffect(() => {
    pollStatus().catch(() => {});
    const t = setInterval(() => pollStatus().catch(() => {}), 20000);
    return () => clearInterval(t);
  }, [pollStatus]);

  const runAuto = async () => {
    setAuto((a) => ({ ...a, running: true }));
    try {
      for (let i = 0; i < 30; i++) {
        const st = await pollStatus();
        if (!st.running) {
          const last = st.log.at(-1);
          if (i > 0 && last?.idle) break;
          await api("/api/autopilot/step", { method: "POST" });
        }
        for (let k = 0; k < 90; k++) {
          await sleep(4000);
          const s2 = await pollStatus().catch(() => null);
          if (s2 && !s2.running) break;
        }
        await load().catch(() => {});
      }
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setAuto((a) => ({ ...a, running: false }));
      await load().catch(() => {});
    }
  };

  const research = () =>
    run("research", async () => {
      if (channelId === "all") throw new Error("Önce bir kanal seç");
      const r = await api<{ topics: Topic[] }>("/api/agents/research", {
        method: "POST",
        body: JSON.stringify({ channel_id: channelId, count: 4, focus: focus || undefined }),
      });
      notify(`${r.topics.length} aday konu eklendi`);
      setTab("pending");
    });

  const openPackage = (t: Topic) =>
    run(t.id, async () => {
      const r = await api<{ scripts: { id: string }[] }>(`/api/topics/${t.id}`);
      if (r.scripts[0]) location.href = `/scripts/${r.scripts[0].id}`;
      else throw new Error("Bu konunun henüz senaryosu yok");
    });

  const publish = (t: Topic, action: "plan" | "unplan" | "uploaded") => {
    if (action === "uploaded" && !confirm(`“${t.title}” YouTube'a yüklendi mi?\n\nVideo, short, kapak ve ses dosyaları silinecek; konu “Yayında”ya geçecek.`)) return;
    return run(t.id, async () => {
      await api(`/api/topics/${t.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      notify(action === "plan" ? "Bugün yüklenecek — hatırlatma gelecek" : action === "uploaded" ? "Yüklendi: dosyalar silindi" : "Yükleme planı kaldırıldı");
      await load();
    });
  };

  const decide = (t: Topic, action: "approve" | "reject" | "reset") =>
    run(t.id, async () => {
      await api(`/api/topics/${t.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      notify(action === "approve" ? "Onaylandı — otomatik pilot doğrulayıp hazırlayacak" : action === "reject" ? "Elendi" : "Adaylara geri alındı");
      await load();
    });

  const chName = (id: string) => channels.find((c) => c.id === id)?.name ?? "";
  const inProgress = (counts.approved ?? 0) + (counts.verified ?? 0) + (counts.scripted ?? 0);

  return (
    <main>
      <SetupChecklist status={status} compact />

      {/* Otomatik pilot */}
      <section className="card hero">
        <div className="row" style={{ alignItems: "center" }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="title">🤖 Otomatik pilot</div>
            <div className="small muted">
              Araştır → editör seçer → doğrula → senaryo, shorts, SEO → risk kontrolü → senin sesinle seslendir → video.
              Her 30 dakikada kendiliğinden çalışır.
            </div>
          </div>
          <NotifyButton />
          <button className="primary big" disabled={auto.running} onClick={runAuto}>
            {auto.running ? "Çalışıyor…" : "▶ Şimdi çalıştır"}
          </button>
        </div>

        <div className="stats">
          <div className="stat"><b>{counts.ready ?? 0}</b><span>hazır</span></div>
          <div className="stat"><b>{inProgress}</b><span>hazırlanıyor</span></div>
          <div className="stat"><b>{counts.pending ?? 0}</b><span>aday</span></div>
          <div className="stat"><b>{counts.published ?? 0}</b><span>yayında</span></div>
        </div>

        {auto.current && <div className="now">⏳ {auto.current}</div>}
        {auto.log.length > 0 && (
          <details className="log">
            <summary className="small">Son işlemler ({auto.log.length})</summary>
            <ul>
              {[...auto.log].reverse().map((l, i) => (
                <li key={i} className={l.error ? "err" : ""}>{fmtLog(l)}</li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <AgentsBoard />

      {/* Kanal seçimi */}
      <div className="chips">
        <button className={channelId === "all" ? "chip on" : "chip"} onClick={() => setChannelId("all")}>Tüm kanallar</button>
        {channels.map((c) => (
          <button key={c.id} className={channelId === c.id ? "chip on" : "chip"} onClick={() => setChannelId(c.id)}>
            {c.name}
          </button>
        ))}
      </div>

      <div className="tabs">
        {TABS.map((t) => {
          const n = t.key === "all" ? undefined : t.key === "scripted" ? inProgress : counts[t.key];
          return (
            <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
              {t.label}{n ? <span className="count">{n}</span> : null}
            </button>
          );
        })}
      </div>

      {tab === "scripted" && (
        <p className="small muted">Onaylı, doğrulanan ve senaryosu yazılan konular burada; otomatik pilot sırayla tamamlar.</p>
      )}

      {topics.length === 0 && (
        <div className="empty">
          {tab === "ready" ? "Henüz hazır video yok. “Şimdi çalıştır” ile otomatik pilotu başlat." : "Bu sekmede konu yok."}
        </div>
      )}

      {(tab === "scripted"
        ? topics.filter((t) => ["approved", "verified", "scripted"].includes(t.status))
        : topics
      ).map((t) => (
        <article className="card topic" key={t.id}>
          <div className="topic-head">
            <span className={`badge ${t.status}`}>{STATUS_TR[t.status]}</span>
            {channelId === "all" && <span className="badge">{chName(t.channel_id)}</span>}
            {t.score != null && <span className="badge">puan {t.score}</span>}
          </div>
          <div className="title">{t.title}</div>
          {t.angle && <div className="muted small">{t.angle}</div>}
          {t.status === "ready" && <Expiry topic={t} />}
          {t.notes && <div className={`note ${t.notes.startsWith("⚠") ? "warn" : ""}`}>{t.notes}</div>}

          <div className="actions" style={{ marginTop: 10 }}>
            {(t.status === "ready" || t.status === "published") && (
              <button className="primary" disabled={busy[t.id]} onClick={() => openPackage(t)}>
                {t.status === "ready" ? "🎬 Videoyu aç & yayınla" : "Paketi aç"}
              </button>
            )}
            {t.status === "ready" && (t.publish_state === "planned" ? (
              <>
                <button className="ok" disabled={busy[t.id]} onClick={() => publish(t, "uploaded")}>✔ Yüklendi</button>
                <button className="ghost" disabled={busy[t.id]} onClick={() => publish(t, "unplan")}>Planı kaldır</button>
              </>
            ) : (
              <>
                <button disabled={busy[t.id]} onClick={() => publish(t, "plan")}>📅 Bugün yüklenecek</button>
                <button className="ok" disabled={busy[t.id]} onClick={() => publish(t, "uploaded")}>✔ Yüklendi</button>
              </>
            ))}
            {t.status === "scripted" && (
              <button disabled={busy[t.id]} onClick={() => openPackage(t)}>Paketi aç</button>
            )}
            {t.status === "pending" && (
              <>
                <button className="ok" disabled={busy[t.id]} onClick={() => decide(t, "approve")}>Onayla</button>
                <button className="bad" disabled={busy[t.id]} onClick={() => decide(t, "reject")}>Ele</button>
              </>
            )}
            {t.status === "rejected" && (
              <button disabled={busy[t.id]} onClick={() => decide(t, "reset")}>Adaylara geri al</button>
            )}
            <button className="ghost" onClick={() => setOpen(open === t.id ? null : t.id)}>
              {open === t.id ? "Kapat" : "Detay"}
            </button>
          </div>

          {open === t.id && <TopicDetail topic={t} />}
        </article>
      ))}

      <details className="card manual">
        <summary className="small muted">Elle konu araştır (seçili kanal için)</summary>
        <div className="bar" style={{ marginTop: 8 }}>
          <input placeholder="Odak (opsiyonel): ör. Süper Lig transferleri" value={focus}
            onChange={(e) => setFocus(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
          <button disabled={channelId === "all" || busy.research} onClick={research}>
            {busy.research ? "Araştırılıyor…" : "Araştır"}
          </button>
        </div>
      </details>

      {toast && <div className={`toast ${toast.err ? "err" : ""}`}>{toast.msg}</div>}
    </main>
  );
}

/** Hazır konunun silinmesine kalan süre ve hatırlatma zamanı */
function Expiry({ topic }: { topic: Topic }) {
  if (!topic.ready_at) return null;
  const left = new Date(topic.ready_at).getTime() + 2 * 86400e3 - Date.now();
  const h = Math.max(0, Math.floor(left / 3600e3));
  const txt = h >= 24 ? `${Math.floor(h / 24)} gün ${h % 24} sa` : `${h} sa`;
  const remind = topic.remind_at ? new Date(topic.remind_at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" }) : null;
  return (
    <div className={`expiry ${h < 12 ? "soon" : ""}`}>
      {topic.publish_state === "planned" ? `📅 Bugün yüklenecek${remind ? ` · hatırlatma ${remind}` : ""} · ` : ""}
      ⏳ “Yüklendi” işaretlenmezse {txt} sonra silinir
    </div>
  );
}

function TopicDetail({ topic }: { topic: Topic }) {
  const [data, setData] = useState<{ claims: Claim[]; scripts: Script[] } | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    api<{ claims: Claim[]; scripts: Script[] }>(`/api/topics/${topic.id}`).then(setData).catch((e) => setErr(e.message));
  }, [topic.id]);

  if (err) return <div className="detail" style={{ color: "var(--bad)" }}>{err}</div>;
  if (!data) return <div className="detail muted">Yükleniyor…</div>;
  const script = data.scripts[0];

  return (
    <div className="detail">
      {topic.summary && <p style={{ marginTop: 0 }}>{topic.summary}</p>}
      {topic.why_now && <p className="small muted">Neden şimdi: {topic.why_now}</p>}

      <h4>Kaynaklar</h4>
      {topic.sources.length === 0 && <div className="muted small">Yok</div>}
      {topic.sources.map((s, i) => (
        <div key={i} className="small ellipsis"><a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a></div>
      ))}

      <h4>Doğrulanan bilgiler ({data.claims.length})</h4>
      {data.claims.length === 0 && <div className="muted small">Henüz doğrulama yapılmadı.</div>}
      {data.claims.map((c) => (
        <div key={c.id} className="claim">
          <span className={`badge ${c.verdict}`}>{STATUS_TR[c.verdict]}</span>
          {c.confidence != null && <span className="muted small">%{Math.round(c.confidence * 100)}</span>}
          <div>{c.claim}</div>
          {c.evidence && <div className="muted small">{c.evidence}</div>}
          <div className="small">
            {c.sources.map((s, i) => <a key={i} href={s.url} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>[{i + 1}]</a>)}
          </div>
        </div>
      ))}

      {script && (
        <>
          <h4>Senaryo v{script.version} · {script.word_count} kelime · ~{Math.round((script.est_duration_sec ?? 0) / 60)} dk</h4>
          <Link href={`/scripts/${script.id}`}><button className="primary">Paketi aç →</button></Link>
        </>
      )}
    </div>
  );
}
