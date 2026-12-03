"use client";

import { useCallback, useEffect, useState } from "react";
import type { Channel, Claim, Script, Topic, TopicStatus } from "@/lib/types";

const TABS: { key: TopicStatus | "all"; label: string }[] = [
  { key: "ready", label: "✅ Hazır" },
  { key: "pending", label: "Bekleyen" },
  { key: "approved", label: "Onaylı" },
  { key: "verified", label: "Doğrulandı" },
  { key: "scripted", label: "Hazırlanıyor" },
  { key: "rejected", label: "Reddedildi" },
  { key: "all", label: "Tümü" },
];

const STATUS_TR: Record<string, string> = {
  pending: "bekliyor", approved: "onaylı", rejected: "reddedildi",
  verified: "doğrulandı", scripted: "hazırlanıyor", ready: "hazır", published: "yayında",
  disputed: "tartışmalı", false: "yanlış", unverifiable: "doğrulanamadı",
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json as T;
}

export default function Panel() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("");
  const [tab, setTab] = useState<TopicStatus | "all">("ready");
  const [auto, setAuto] = useState<{ running: boolean; log: string[] }>({ running: false, log: [] });
  const [topics, setTopics] = useState<Topic[]>([]);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [count, setCount] = useState(5);
  const [focus, setFocus] = useState("");
  const [open, setOpen] = useState<string | null>(null);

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
    api<{ channels: Channel[] }>("/api/channels")
      .then((r) => { setChannels(r.channels); if (r.channels[0]) setChannelId(r.channels[0].id); })
      .catch((e) => notify(e.message, true));
  }, []);

  const load = useCallback(async () => {
    if (!channelId) return;
    const r = await api<{ topics: Topic[] }>(`/api/topics?channel_id=${channelId}&status=${tab}`);
    setTopics(r.topics);
  }, [channelId, tab]);

  useEffect(() => { load().catch((e) => notify(e.message, true)); }, [load]);

  const research = () =>
    run("research", async () => {
      const r = await api<{ topics: Topic[] }>("/api/agents/research", {
        method: "POST",
        body: JSON.stringify({ channel_id: channelId, count, focus: focus || undefined }),
      });
      notify(`${r.topics.length} yeni konu eklendi`);
      setTab("pending");
      await load();
    });

  // Otomatik pilot: iş kalmayana kadar adım adım ilerlet (her adım ayrı istek → 300 sn sınırına takılmaz)
  const runAuto = async () => {
    setAuto({ running: true, log: ["Başladı…"] });
    const add = (line: string) => setAuto((a) => ({ ...a, log: [...a.log, line].slice(-40) }));
    try {
      for (let i = 0; i < 40; i++) {
        const r = await api<{ idle: boolean; action: string; detail?: string; channel?: string; error?: string }>(
          "/api/autopilot/step", { method: "POST" }
        );
        add(`${r.error ? "⚠" : r.idle ? "■" : "✓"} ${r.channel ? `[${r.channel}] ` : ""}${r.action}${r.detail ? ` — ${r.detail}` : ""}${r.error ? ` — ${r.error}` : ""}`);
        await load();
        if (r.idle) break;
      }
    } catch (e) {
      add(`⚠ ${(e as Error).message}`);
    } finally {
      setAuto((a) => ({ ...a, running: false }));
    }
  };

  const openPackage = (t: Topic) =>
    run(t.id, async () => {
      const r = await api<{ scripts: { id: string }[] }>(`/api/topics/${t.id}`);
      if (r.scripts[0]) location.href = `/scripts/${r.scripts[0].id}`;
    });

  const decide = (t: Topic, action: "approve" | "reject" | "reset") =>
    run(t.id, async () => {
      await api(`/api/topics/${t.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      notify(action === "approve" ? "Onaylandı → 'Onaylı' sekmesine taşındı" : action === "reject" ? "Reddedildi" : "Geri alındı");
      setTopics((list) => list.filter((x) => x.id !== t.id || tab === "all"));
      if (tab === "all") await load();
    });

  const agent = (t: Topic, name: "verify" | "script") =>
    run(t.id, async () => {
      const r = await api<{ passed?: boolean; notes?: string }>(`/api/agents/${name}`, {
        method: "POST",
        body: JSON.stringify({ topic_id: t.id }),
      });
      if (name === "verify") notify(r.passed ? "Doğrulama geçti" : `Doğrulama geçmedi: ${r.notes}`, !r.passed);
      else notify("Senaryo oluşturuldu");
      await load();
      setOpen(t.id);
    });

  return (
    <main>
      <h1>Konular</h1>

      <div className="card" style={{ borderColor: "var(--accent)" }}>
        <div className="row">
          <div>
            <div className="title">🤖 Otomatik pilot</div>
            <div className="small muted">
              Ajanlar konu bulur, editör seçer, iddiaları doğrular, senaryo + shorts + SEO yazar, risk kontrolü yapar.
              Hazır paketler "✅ Hazır" sekmesine düşer; sana ses kaydı ve yayın onayı kalır. Her 30 dk'da kendiliğinden çalışır.
            </div>
          </div>
          <button className="primary" disabled={auto.running} onClick={runAuto}>
            {auto.running ? "Çalışıyor…" : "Şimdi çalıştır"}
          </button>
        </div>
        {auto.log.length > 0 && <pre className="script small" style={{ marginTop: 8, maxHeight: 220 }}>{auto.log.join("\n")}</pre>}
      </div>

      <details style={{ marginBottom: 12 }}>
        <summary className="small muted">Elle konu araştır</summary>
      <div className="bar" style={{ marginTop: 8 }}>

        <input
          placeholder="Odak (opsiyonel): ör. Süper Lig transferleri"
          value={focus} onChange={(e) => setFocus(e.target.value)} style={{ flex: 1, minWidth: 200 }}
        />
        <input
          type="number" min={1} max={15} value={count}
          onChange={(e) => setCount(Number(e.target.value))} style={{ width: 64 }}
        />
        <button className="primary" disabled={!channelId || busy.research} onClick={research}>
          {busy.research ? "Araştırılıyor…" : "Konu araştır"}
        </button>
      </div>
      </details>

      <div className="bar">
        <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
          {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>

      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {topics.length === 0 && <p className="muted">Bu sekmede konu yok.</p>}

      {topics.map((t) => (
        <div className="card" key={t.id}>
          <div className="row">
            <div style={{ flex: 1, minWidth: 240 }}>
              <div>
                <span className={`badge ${t.status}`}>{STATUS_TR[t.status]}</span>
                {t.score != null && <span className="badge">puan {t.score}</span>}
              </div>
              <div className="title">{t.title}</div>
              {t.angle && <div className="muted">{t.angle}</div>}
              {t.summary && <div style={{ marginTop: 6 }}>{t.summary}</div>}
              {t.why_now && <div className="muted small" style={{ marginTop: 4 }}>Neden şimdi: {t.why_now}</div>}
              {t.notes && <div className="small" style={{ marginTop: 4, color: "var(--warn)" }}>{t.notes}</div>}
            </div>

            <div className="actions">
              {t.status === "pending" && (
                <>
                  <button className="ok" disabled={busy[t.id]} onClick={() => decide(t, "approve")}>Onayla</button>
                  <button className="bad" disabled={busy[t.id]} onClick={() => decide(t, "reject")}>Reddet</button>
                </>
              )}
              {t.status === "rejected" && (
                <button disabled={busy[t.id]} onClick={() => decide(t, "reset")}>Geri al</button>
              )}
              {(t.status === "approved" || t.status === "verified") && (
                <button disabled={busy[t.id]} onClick={() => agent(t, "verify")}>
                  {busy[t.id] ? "Çalışıyor…" : t.status === "verified" ? "Yeniden doğrula" : "Doğrula"}
                </button>
              )}
              {(t.status === "verified" || t.status === "scripted") && (
                <button className="primary" disabled={busy[t.id]} onClick={() => agent(t, "script")}>
                  {busy[t.id] ? "Yazılıyor…" : t.status === "scripted" ? "Yeni versiyon" : "Senaryo yaz"}
                </button>
              )}
              {(t.status === "ready" || t.status === "scripted" || t.status === "published") && (
                <button className="ok" disabled={busy[t.id]} onClick={() => openPackage(t)}>
                  {t.status === "ready" ? "🎙 Kaydet & yayınla →" : "Paketi aç →"}
                </button>
              )}
              <button onClick={() => setOpen(open === t.id ? null : t.id)}>
                {open === t.id ? "Kapat" : "Detay"}
              </button>
            </div>
          </div>

          {open === t.id && <TopicDetail id={t.id} sources={t.sources} />}
        </div>
      ))}

      {toast && <div className={`toast ${toast.err ? "err" : ""}`}>{toast.msg}</div>}
    </main>
  );
}

function TopicDetail({ id, sources }: { id: string; sources: Topic["sources"] }) {
  const [data, setData] = useState<{ claims: Claim[]; scripts: Script[] } | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    api<{ claims: Claim[]; scripts: Script[] }>(`/api/topics/${id}`)
      .then(setData)
      .catch((e) => setErr(e.message));
  }, [id]);

  if (err) return <div className="detail" style={{ color: "var(--bad)" }}>{err}</div>;
  if (!data) return <div className="detail muted">Yükleniyor…</div>;

  const script = data.scripts[0];

  return (
    <div className="detail">
      <h4>Kaynaklar</h4>
      {sources.length === 0 && <div className="muted small">Yok</div>}
      {sources.map((s, i) => (
        <div key={i} className="small">
          <a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>
        </div>
      ))}

      <h4>İddialar ({data.claims.length})</h4>
      {data.claims.length === 0 && <div className="muted small">Henüz doğrulama yapılmadı.</div>}
      {data.claims.map((c) => (
        <div key={c.id} className="claim">
          <span className={`badge ${c.verdict}`}>{STATUS_TR[c.verdict]}</span>
          {c.confidence != null && <span className="muted small">%{Math.round(c.confidence * 100)} </span>}
          <div>{c.claim}</div>
          {c.evidence && <div className="muted small">{c.evidence}</div>}
          <div className="small">
            {c.sources.map((s, i) => (
              <a key={i} href={s.url} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>
                [{i + 1}]
              </a>
            ))}
          </div>
        </div>
      ))}

      {script && (
        <>
          <h4>
            Senaryo v{script.version} · {script.word_count} kelime · ~
            {Math.round((script.est_duration_sec ?? 0) / 60)} dk
          </h4>
          <div className="title">{script.title}</div>
          <a href={`/scripts/${script.id}`}>
            <button className="primary" style={{ margin: "8px 0" }}>Kayıt, video ve yayın →</button>
          </a>
          {script.sections.map((s, i) => (
            <div key={i} style={{ marginTop: 8 }}>
              <strong>{s.heading}</strong>
              {s.visual_notes && <div className="muted small">🎬 {s.visual_notes}</div>}
            </div>
          ))}
          <h4>Tam metin</h4>
          <pre className="script">{script.full_text}</pre>
          <button onClick={() => navigator.clipboard.writeText(script.full_text)}>Metni kopyala</button>
        </>
      )}
    </div>
  );
}
