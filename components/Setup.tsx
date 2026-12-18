"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

export interface Status {
  env: Record<string, boolean>;
  voice_profile: boolean;
  worker: { at?: string; pexels?: boolean } | null;
  youtube: { channel_id: string; youtube_title: string | null }[];
}

export function useStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const reload = () => api<Status>("/api/status").then(setStatus).catch(() => {});
  useEffect(() => { reload(); }, []);
  return { status, reload };
}

interface Item { ok: boolean; title: string; how: string; required: boolean }

export function setupItems(s: Status): Item[] {
  const e = s.env;
  const workerAge = s.worker?.at ? (Date.now() - new Date(s.worker.at).getTime()) / 3600e3 : null;
  return [
    { ok: e.gemini || e.groq || e.anthropic, required: true, title: "Yapay zekâ anahtarı",
      how: "Vercel → Environment Variables: GEMINI_API_KEY (aistudio.google.com, ücretsiz)" },
    { ok: e.groq, required: false, title: "Yedek yapay zekâ (Groq)",
      how: "Gemini yoğunken devreye girer. console.groq.com → API Keys (ücretsiz, kart yok) → Vercel'e GROQ_API_KEY" },
    { ok: e.tavily || (e.anthropic && !e.gemini), required: true, title: "Web araması (Tavily)",
      how: "app.tavily.com (ücretsiz) → Vercel'e TAVILY_API_KEY" },
    { ok: s.voice_profile, required: true, title: "Ses profili (senin sesin)",
      how: "Ayarlar → Ses profili: 3 kısa metni oku, kaydet" },
    { ok: workerAge !== null && workerAge < 1, required: true, title: "Video worker'ı (bilgisayarın)",
      how: "Bilgisayarında 'Icerik Ajani Worker' penceresi açık olmalı (masaüstü kısayolu). Kurulum: worker\\windows\\kurulum.cmd"},
    { ok: !!s.worker?.pexels, required: false, title: "Stok video (Pixabay veya Pexels)",
      how: "pixabay.com/api/docs → giriş yap, sayfadaki 'key' değeri → worker klasöründeki .env dosyasında PIXABAY_API_KEY. Yoksa videolar düz arka planla çıkar." },
    { ok: !!e.tmdb, required: false, title: "Dizi/film görselleri (TMDB, isteğe bağlı)",
      how: "themoviedb.org → üye ol → Ayarlar → API → 'API Read Access Token' → Vercel ortam değişkeni TMDB_API_KEY. Yoksa yalnızca Wikimedia fotoğrafları + stok video kullanılır." },
      ];
}

export function SetupChecklist({ status, compact }: { status: Status | null; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!status) return null;
  const items = setupItems(status);
  const missingRequired = items.filter((i) => i.required && !i.ok);
  const done = items.filter((i) => i.ok).length;
  if (compact && !missingRequired.length) return null;

  return (
    <div className={`card setup ${missingRequired.length ? "warn" : ""}`}>
      <div className="row" style={{ alignItems: "center" }}>
        <div>
          <div className="title">{missingRequired.length ? `⚙️ Kurulum: ${missingRequired.length} zorunlu adım eksik` : "✅ Kurulum tamam"}</div>
          <div className="small muted">{done}/{items.length} adım hazır</div>
        </div>
        {compact && <button onClick={() => setOpen(!open)}>{open ? "Gizle" : "Ne eksik?"}</button>}
      </div>
      {(open || !compact) && (
        <ul className="checklist">
          {items.map((i) => (
            <li key={i.title} className={i.ok ? "ok" : i.required ? "missing" : "optional"}>
              <span className="mark">{i.ok ? "✓" : i.required ? "!" : "○"}</span>
              <div>
                <div>{i.title}{!i.required && <span className="muted small"> · opsiyonel</span>}</div>
                {!i.ok && <div className="small muted">{i.how}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
