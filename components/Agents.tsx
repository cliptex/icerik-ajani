"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/api";

type Agent = {
  key: string; name: string; icon: string; job: string;
  working: string | null;
  last: { min: number | null; ok: boolean; topic: string | null; error: string | null } | null;
  today: number; errors: number;
};
type Media = {
  workers: { n: number; status: string; checked_min: number | null }[];
  rendering: { kind: string; topic: string | null; min: number | null }[];
  queued: { voice: number; long: number; short: number };
  done24h: { long: number; short: number };
  tts: { line: string; min: number | null } | null;
};
type Activity = { running: boolean; current: string | null; agents: Agent[]; media: Media };

const KIND: Record<string, string> = { voice: "Seslendirme", long: "Uzun video", short: "Short" };
const WSTAT: Record<string, string> = { RUNNING: "çalışıyor", QUEUED: "sırada", COMPLETE: "boşta", ERROR: "hata", CANCEL_ACKNOWLEDGED: "durdu" };

export const since = (m: number | null | undefined) =>
  m == null ? "" : m < 1 ? "az önce" : m < 60 ? `${m} dk önce` : m < 1440 ? `${Math.round(m / 60)} sa önce` : `${Math.round(m / 1440)} gün önce`;

/** Her ajanın şu an ne yaptığı + Kaggle işçileri (seslendirme/video). 15 sn'de bir yenilenir. */
export function AgentsBoard() {
  const [a, setA] = useState<Activity | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try { setA(await api<Activity>("/api/activity")); setErr(""); } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (err && !a) return <div className="card small muted">Ajan durumu alınamadı: {err}</div>;
  if (!a) return <div className="agents"><div className="agent skeleton" /><div className="agent skeleton" /><div className="agent skeleton" /></div>;

  const m = a.media;
  return (
    <section className="board">
      <div className="board-head">
        <h2>Ajanlar</h2>
        <span className={`pill ${a.running ? "live" : ""}`}>{a.running ? "● Çalışıyor" : "○ Bekliyor"}</span>
      </div>

      <div className="agents">
        {a.agents.map((g) => (
          <div key={g.key} className={`agent ${g.working ? "on" : ""}`}>
            <div className="agent-top">
              <span className="agent-icon" aria-hidden="true">{g.icon}</span>
              <div style={{ minWidth: 0 }}>
                <div className="agent-name">{g.name}</div>
                <div className="agent-job">{g.job}</div>
              </div>
            </div>
            {g.working ? (
              <div className="agent-now"><span className="dot" />{g.working}</div>
            ) : g.last ? (
              <div className={`agent-last ${g.last.ok ? "" : "bad"}`}>
                {g.last.ok ? "Son iş" : "Son deneme hata"} · {since(g.last.min)}
                {g.last.topic && <div className="ellipsis">{g.last.topic}</div>}
              </div>
            ) : (
              <div className="agent-last">Son 3 günde iş yok</div>
            )}
            <div className="agent-foot">Bugün {g.today}{g.errors ? ` · ${g.errors} hata` : ""}</div>
          </div>
        ))}
      </div>

      <div className="media-panel">
        <div className="media-col">
          <div className="media-title">🎙️ Seslendirme ve 🎬 video (Kaggle)</div>
          <div className="workers">
            {m.workers.map((w) => (
              <span key={w.n} className={`pill ${w.status === "RUNNING" ? "live" : w.status === "ERROR" ? "bad" : ""}`}>
                İşçi {w.n}: {WSTAT[w.status] ?? w.status}
              </span>
            ))}
          </div>
          {m.rendering.length === 0 && <div className="small muted">Şu an işlenen yok.</div>}
          {m.rendering.map((r, i) => (
            <div key={i} className="media-job">
              <span className="dot" /><b>{KIND[r.kind] ?? r.kind}</b> {r.topic && <>— {r.topic}</>}
              <span className="muted small"> · {since(r.min)} başladı</span>
            </div>
          ))}
          {m.tts && <div className="small muted" style={{ marginTop: 6 }}>Son seslendirme adımı: {m.tts.line.replace(/^\[tts\]\s*/, "")} · {since(m.tts.min)}</div>}
        </div>
        <div className="media-stats">
          <div className="stat"><b>{m.queued.voice}</b><span>seslendirme sırada</span></div>
          <div className="stat"><b>{m.queued.long + m.queued.short}</b><span>video sırada</span></div>
          <div className="stat"><b>{m.done24h.long}</b><span>video (24 sa)</span></div>
          <div className="stat"><b>{m.done24h.short}</b><span>short (24 sa)</span></div>
        </div>
      </div>
    </section>
  );
}

/** Bu cihazı "Yüklenecek" hatırlatmalarına abone eder (Web Push). */
export function NotifyButton() {
  const [state, setState] = useState<"idle" | "on" | "busy" | "na">("idle");
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) { setState("na"); return; }
    if (Notification.permission === "granted") {
      navigator.serviceWorker.getRegistration("/sw.js").then((r) => r?.pushManager.getSubscription()).then((s) => s && setState("on")).catch(() => {});
    }
  }, []);
  const enable = async () => {
    setState("busy");
    try {
      const { configured, key } = await api<{ configured: boolean; key: string | null }>("/api/push/key");
      if (!configured || !key) throw new Error("Sunucuda bildirim anahtarı tanımlı değil");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Bildirim izni verilmedi");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
      await api("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub.toJSON()) });
      setState("on");
    } catch (e) {
      alert((e as Error).message + (/iphone|ipad/i.test(navigator.userAgent) ? "\n\niPhone'da önce Paylaş → Ana Ekrana Ekle ile paneli uygulama gibi açman gerekir." : ""));
      setState("idle");
    }
  };
  if (state === "na") return null;
  return (
    <button className={state === "on" ? "ghost" : ""} disabled={state === "busy" || state === "on"} onClick={enable}>
      {state === "on" ? "🔔 Bildirimler açık" : state === "busy" ? "Açılıyor…" : "🔔 Hatırlatmaları aç"}
    </button>
  );
}
