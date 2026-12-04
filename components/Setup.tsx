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
    { ok: workerAge !== null && workerAge < 24 * 7, required: true, title: "Video worker'ı (GitHub Actions)",
      how: "GitHub → cliptex/icerik-ajani → Settings → Secrets → Actions: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET (+ PIXABAY_API_KEY)" },
    { ok: !!s.worker?.pexels, required: false, title: "Stok video (Pixabay veya Pexels)",
      how: "pixabay.com/api/docs → giriş yap, sayfadaki 'key' değeri → GitHub secret PIXABAY_API_KEY. Yoksa videolar düz arka planla çıkar." },
    { ok: e.worker_dispatch, required: false, title: "Videoyu anında başlat",
      how: "GitHub fine-grained token (bu repo, Actions: write) → Vercel'e GITHUB_DISPATCH_TOKEN. Yoksa 30 dk içinde başlar." },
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
