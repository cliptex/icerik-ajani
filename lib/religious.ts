import "server-only";
import { z } from "zod";
import { runAgent } from "./agent";
import { db, must } from "./supabase";
import { kickWorker } from "./worker";
import type { Channel } from "./types";

/**
 * Dini shorts kanalı (settings.format = "religious"). Araştırma/doğrulama hattına girmez; içerik
 * güvenilir kaynaklardan birebir alınır, yapay zekâ ayet ya da hadis UYDURMAZ:
 *  - ayet: Kur'an metni + Elmalılı meali (alquran.cloud) + hafız tilaveti (Mishary Alafasy, ayet ayet ses)
 *  - hadis: HadeethEnc.com Türkçe hadis (sahih/hasen; metin değiştirilmeden), kanal sahibinin klon sesiyle
 *  - cuma: Perşembe akşamı ve Cuma günü cuma mesajı + dua (yalnızca bu mesajı yapay zekâ yazar; alıntı yapmaz)
 * Görüntü: arka planda Kur'an/cami fotoğrafı, ortada soluklaşarak geçen yazılar (worker/render.mjs → renderReligious).
 */

export const isReligious = (c?: Channel | null) => ((c?.settings ?? {}) as Record<string, unknown>).format === "religious";

type Kind = "ayet" | "hadis" | "cuma";

// Kısa, tanınmış ve anlamı kendi içinde tamamlanan ayet grupları (sure, başlangıç, bitiş)
const AYAT: [number, number, number][] = [
  [1, 1, 7], [112, 1, 4], [113, 1, 5], [114, 1, 6], [103, 1, 3], [108, 1, 3], [94, 1, 8], [93, 1, 11],
  [2, 255, 255], [2, 285, 286], [2, 152, 153], [2, 186, 186], [2, 201, 201], [2, 45, 46], [3, 8, 8],
  [3, 139, 139], [3, 173, 173], [3, 190, 191], [7, 23, 23], [9, 51, 51], [13, 28, 28], [14, 7, 7],
  [16, 97, 97], [17, 80, 80], [18, 10, 10], [20, 25, 28], [20, 114, 114], [21, 87, 87], [23, 118, 118],
  [25, 74, 74], [28, 24, 24], [29, 69, 69], [39, 53, 53], [40, 60, 60], [49, 10, 10], [49, 13, 13],
  [50, 16, 16], [59, 22, 24], [65, 2, 3], [6, 162, 163], [2, 286, 286], [64, 11, 11], [3, 26, 27],
  [57, 4, 4], [11, 88, 88], [12, 87, 87], [17, 23, 24], [31, 17, 17], [33, 41, 43], [36, 82, 83],
  [55, 26, 27], [67, 1, 2], [97, 1, 5], [99, 7, 8], [102, 1, 8], [105, 1, 5], [107, 1, 7], [109, 1, 6], [110, 1, 3],
];

const SURE_TR: Record<number, string> = {
  1: "Fâtiha", 2: "Bakara", 3: "Âl-i İmrân", 6: "En'âm", 7: "A'râf", 9: "Tevbe", 11: "Hûd", 12: "Yûsuf", 13: "Ra'd",
  14: "İbrâhîm", 16: "Nahl", 17: "İsrâ", 18: "Kehf", 20: "Tâhâ", 21: "Enbiyâ", 23: "Mü'minûn", 25: "Furkân",
  28: "Kasas", 29: "Ankebût", 31: "Lokmân", 33: "Ahzâb", 36: "Yâsîn", 39: "Zümer", 40: "Mü'min", 49: "Hucurât",
  50: "Kâf", 55: "Rahmân", 57: "Hadîd", 59: "Haşr", 64: "Teğâbün", 65: "Talâk", 67: "Mülk", 93: "Duhâ",
  94: "İnşirâh", 97: "Kadir", 99: "Zilzâl", 102: "Tekâsür", 103: "Asr", 105: "Fîl", 107: "Mâûn", 108: "Kevser",
  109: "Kâfirûn", 110: "Nasr", 112: "İhlâs", 113: "Felak", 114: "Nâs",
};

function istanbulNow() { return new Date(Date.now() + 3 * 3600e3); }
function istanbulDayStartIso() {
  const n = istanbulNow();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - 3 * 3600e3).toISOString();
}

async function getUsed(): Promise<{ ayat: string[]; hadis: number[] }> {
  const { data } = await db().from("app_settings").select("value").eq("key", "religious_used").maybeSingle();
  const v = (data?.value ?? {}) as { ayat?: string[]; hadis?: number[] };
  return { ayat: v.ayat ?? [], hadis: v.hadis ?? [] };
}
async function saveUsed(u: { ayat: string[]; hadis: number[] }) {
  await must(db().from("app_settings").upsert({
    key: "religious_used", value: { ayat: u.ayat.slice(-45), hadis: u.hadis.slice(-400) },
  }), "kullanılan dini içerik");
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as T;
}

/* ── ayet ── */
type AyahEd = { number: number; text: string; audio?: string; numberInSurah: number; surah: { number: number } };

async function buildAyet(used: string[]) {
  const pool = AYAT.filter(([s, a]) => !used.includes(`${s}:${a}`));
  const [s, from, to] = (pool.length ? pool : AYAT)[Math.floor(Math.random() * (pool.length || AYAT.length))];
  const ayahs: { ref: string; ar: string; tr: string; audio: string }[] = [];
  for (let a = from; a <= to; a++) {
    const j = await getJson<{ data: AyahEd[] }>(`https://api.alquran.cloud/v1/ayah/${s}:${a}/editions/quran-uthmani,tr.yazir,ar.alafasy`);
    const [ar, tr, au] = j.data;
    const audio = au?.audio || `https://cdn.islamic.network/quran/audio/128/ar.alafasy/${ar.number}.mp3`;
    // Besmele Fâtiha dışında ilk ayetin metnine eklenmiş gelir; ekranda ayrı göstermeye gerek yok
    const arText = s !== 1 && a === 1 ? ar.text.replace(/^بِسْمِ\S*\s+\S+\s+\S+\s+\S+\s*/u, "") : ar.text;
    ayahs.push({ ref: `${s}:${a}`, ar: arText.trim(), tr: tr.text.trim(), audio });
  }
  const name = SURE_TR[s] ?? `${s}. sure`;
  const refTxt = from === to ? `${name} Sûresi, ${from}. âyet` : `${name} Sûresi, ${from}-${to}. âyetler`;
  const meal = ayahs.map((x) => x.tr).join(" ");
  return {
    key: `${s}:${from}`,
    title: `${name} Sûresi ${from === to ? `${from}. Âyet` : `${from}-${to}. Âyetler`} | Türkçe Meali`,
    text: meal,
    spec: { style: "religious", type: "ayet", ref: refTxt, ayahs, credit: "Tilavet: Mishary Râşid Alafasy · Meal: Elmalılı Hamdi Yazır" },
    description: `${refTxt}\n\n${meal}\n\nTilavet: Mishary Râşid Alafasy\nMeal: Elmalılı Hamdi Yazır\n\n#kuran #ayet #kuranıkerim #shorts`,
    tags: ["kuran", "kuranı kerim", "ayet", "meal", `${name} suresi`, "tilavet", "dini", "shorts"],
  };
}

/* ── hadis (HadeethEnc) ── */
type HCat = { id: string; title: string; hadeeths_count: string; parent_id: string | null };
type HOne = { id: string; title: string; hadeeth: string; attribution: string; grade: string };

async function buildHadis(used: number[]) {
  const cats = await getJson<HCat[]>("https://hadeethenc.com/api/v1/categories/roots/?language=tr");
  for (let tries = 0; tries < 6; tries++) {
    const cat = cats[Math.floor(Math.random() * cats.length)];
    const pages = Math.max(1, Math.ceil(Number(cat.hadeeths_count || 20) / 20));
    const page = 1 + Math.floor(Math.random() * Math.min(pages, 10));
    const list = await getJson<{ data: { id: string; title: string }[] }>(
      `https://hadeethenc.com/api/v1/hadeeths/list/?language=tr&category_id=${cat.id}&page=${page}&per_page=20`);
    const cands = (list.data ?? []).filter((h) => !used.includes(Number(h.id)));
    for (const c of cands.sort(() => Math.random() - 0.5).slice(0, 5)) {
      const h = await getJson<HOne>(`https://hadeethenc.com/api/v1/hadeeths/one/?language=tr&id=${c.id}`);
      const text = (h.hadeeth ?? "").replace(/\s+/g, " ").trim();
      const okGrade = /sahih|hasen|sahîh|hasen/i.test(h.grade ?? "");
      if (!okGrade || text.length < 40 || text.length > 420) continue;
      return {
        key: Number(h.id),
        title: `${(h.title || text).replace(/\s+/g, " ").slice(0, 70).trim()} | Hadis-i Şerif`,
        text,
        spec: { style: "religious", type: "hadis", ref: [h.attribution, h.grade].filter(Boolean).join(" · "), credit: "Kaynak: HadeethEnc.com" },
        description: `${text}\n\n${h.attribution ?? ""}${h.grade ? ` (${h.grade})` : ""}\nKaynak: HadeethEnc.com — Hadis Ansiklopedisi\n\n#hadis #hadisişerif #peygamberimiz #shorts`,
        tags: ["hadis", "hadis-i şerif", "sünnet", "peygamberimiz", "dini", "shorts"],
      };
    }
  }
  throw new Error("Uygun uzunlukta sahih/hasen hadis bulunamadı (HadeethEnc)");
}

/* ── cuma mesajı ── */
const CumaOut = z.object({ title: z.string().min(3), text: z.string().min(40).max(600) });

async function buildCuma(channel: Channel) {
  const { data } = await runAgent({ agent: "cuma", channel, input: { day: "Cuma" }, schema: CumaOut, maxTokens: 800, webSearch: false });
  return {
    key: null,
    title: `${data.title.slice(0, 70)} | Hayırlı Cumalar`,
    text: data.text.trim(),
    spec: { style: "religious", type: "cuma", ref: "Hayırlı Cumalar", credit: "" },
    description: `${data.text.trim()}\n\nHayırlı cumalar.\n\n#cuma #hayırlıcumalar #cumamesajları #dua #shorts`,
    tags: ["cuma mesajları", "hayırlı cumalar", "cuma duası", "dua", "dini", "shorts"],
  };
}

function kindFor(countToday: number): Kind {
  const n = istanbulNow();
  const dow = n.getUTCDay(); // 4 = Perşembe, 5 = Cuma
  const friday = dow === 5 || (dow === 4 && n.getUTCHours() >= 17);
  if (friday && countToday === 0) return "cuma";
  return countToday % 2 === 0 ? "ayet" : "hadis";
}

/** Günlük içerik üretimi + medya akışı. İş yaptıysa açıklama döner, yapacak iş yoksa null. */
export async function religiousStep(channel: Channel): Promise<{ action: string; detail?: string; topic_id?: string } | null> {
  // 1) Hattaki dini konuların medya adımları
  const { data: topics } = await db().from("topics").select("id, title").eq("channel_id", channel.id).eq("status", "scripted").limit(10);
  for (const t of topics ?? []) {
    const { data: shorts } = await db().from("shorts").select("id, audio_path, spec").eq("topic_id", t.id);
    for (const sh of shorts ?? []) {
      const spec = (sh.spec ?? {}) as { type?: Kind };
      const { data: jobs } = await db().from("render_jobs").select("kind, status, error").eq("short_id", sh.id).order("created_at", { ascending: false });
      const voice = (jobs ?? []).find((j) => j.kind === "voice");
      const render = (jobs ?? []).find((j) => j.kind === "short");
      const needsVoice = spec.type !== "ayet" && !sh.audio_path;
      if (needsVoice) {
        if (voice && (voice.status === "queued" || voice.status === "rendering")) continue;
        if (voice?.status === "failed") {
          await must(db().from("topics").update({ status: "ready", notes: `⚠ Seslendirme başarısız: ${voice.error ?? ""}`.slice(0, 500) }).eq("id", t.id), "dini konu hata");
          return { action: "Dini short seslendirilemedi", topic_id: t.id };
        }
        await must(db().from("render_jobs").insert({ kind: "voice", short_id: sh.id }), "dini short ses");
        await kickWorker();
        return { action: "Dini short seslendirmeye alındı", detail: t.title, topic_id: t.id };
      }
      if (!render) {
        await must(db().from("render_jobs").insert({ kind: "short", short_id: sh.id }), "dini short kurgu");
        await kickWorker();
        return { action: "Dini short kurguya alındı", detail: t.title, topic_id: t.id };
      }
      if (render.status === "queued" || render.status === "rendering") continue;
      const ok = render.status === "done";
      await must(db().from("topics").update({
        status: "ready", notes: ok ? "✅ Short hazır." : `⚠ Kurgu başarısız: ${render.error ?? ""}`.slice(0, 500),
      }).eq("id", t.id), "dini konu hazır");
      return { action: ok ? "Dini short hazır" : "Dini short kurgulanamadı", detail: t.title, topic_id: t.id };
    }
  }

  // 2) Bugünün içeriği eksikse yenisini oluştur
  const daily = Math.min(6, Math.max(1, Number((channel.settings as Record<string, unknown>)?.daily_videos ?? 2)));
  const { count } = await db().from("topics").select("id", { count: "exact", head: true })
    .eq("channel_id", channel.id).gte("created_at", istanbulDayStartIso());
  if ((count ?? 0) >= daily) return null;

  const kind = kindFor(count ?? 0);
  const used = await getUsed();
  const item = kind === "ayet" ? await buildAyet(used.ayat) : kind === "hadis" ? await buildHadis(used.hadis) : await buildCuma(channel);

  const { data: topic } = await must(db().from("topics").insert({
    channel_id: channel.id, title: item.title.replace(/ \|.*$/, ""), angle: kind === "ayet" ? "Âyet ve meali" : kind === "hadis" ? "Hadis-i şerif" : "Cuma mesajı",
    summary: item.text.slice(0, 300), status: "scripted", approved_at: new Date().toISOString(), sources: [],
  }).select("id").single(), "dini konu");
  const { data: script } = await must(db().from("scripts").insert({
    topic_id: topic!.id, channel_id: channel.id, title: item.title, full_text: item.text, hook: null, sections: [], version: 1,
  }).select("id").single(), "dini senaryo");
  await must(db().from("shorts").insert({
    script_id: script!.id, topic_id: topic!.id, title: item.title.slice(0, 100), hook: "", text: item.text,
    spec: item.spec, broll_queries: [], entities: [],
    seo: { titles: [item.title.slice(0, 100)], description: item.description, tags: item.tags, hashtags: [] },
  }), "dini short");
  if (kind === "ayet") used.ayat.push(item.key as string);
  if (kind === "hadis") used.hadis.push(item.key as number);
  await saveUsed(used);
  return { action: `Dini içerik hazırlandı (${kind === "ayet" ? "âyet" : kind === "hadis" ? "hadis" : "cuma mesajı"})`, detail: item.title, topic_id: topic!.id };
}
