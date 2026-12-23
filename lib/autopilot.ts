import "server-only";
import { isReligious, religiousStep } from "./religious";
import { db, must } from "./supabase";
import { researchTopics } from "./pipeline";
import {
  stepEditor, stepPronounce, stepRisk, stepScript, stepSeoLong, stepSeoShort, stepShorts, stepVerify, stepVisuals,
} from "./steps";
import type { Channel, FullScript } from "./types";
import { enqueueVoice, getVoiceProfile } from "./voice";
import { kickWorker } from "./worker";

/**
 * Otomatik pilot: her çağrıda hattı TEK adım ilerletir (Vercel 300 sn sınırı yüzünden).
 * Öncelik: yarım kalan videoyu bitir → senaryo → doğrulama → editör kararı → yeni araştırma.
 *
 * Kanal ayarları (channels.settings):
 *   autopilot (varsayılan true)  — bu kanal otomatik çalışsın mı
 *   daily_videos (varsayılan 1)  — günde kaç konu onaylansın
 *   daily_topics (varsayılan 4)  — araştırmada kaç aday üretilsin
 */
export interface StepResult {
  idle: boolean;
  action: string;
  detail?: string;
  topic_id?: string;
  channel?: string;
  error?: string;
}

const MAX_AUTO_ERRORS = 3;

// Çalışan adımın adını panele yazmak için (autopilot_state.running)
let announce: (label: string) => Promise<void> = async () => {};
const MAX_SCRIPT_VERSIONS = 3; // risk yüksekse en fazla 2 kez yeniden yaz
const RESEARCH_RETRY_MS = 60 * 60 * 1000;

function istanbulDayStart(): Date {
  // Europe/Istanbul = UTC+3 (yaz saati yok)
  const now = new Date(Date.now() + 3 * 3600e3);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 3 * 3600e3);
}

async function activeChannels(): Promise<Channel[]> {
  const { data } = await db().from("channels").select("*").order("created_at");
  return ((data ?? []) as Channel[]).filter((c) => (c.settings as Record<string, unknown>)?.autopilot !== false);
}

// Google yoğunluğu / zaman aşımı / kota gibi geçici hatalar konunun hata hakkını yemez
const TRANSIENT = /zaman aşımı|aborted|high demand|overloaded|unavailable|kota|quota|429|503|504|rate limit/i;

async function bumpError(topicId: string, msg: string) {
  const { data } = await db().from("topics").select("auto_errors").eq("id", topicId).single();
  if (TRANSIENT.test(msg)) {
    await must(db().from("topics").update({ notes: `⏳ Geçici hata, sonraki turda tekrar denenecek: ${msg}`.slice(0, 1000) }).eq("id", topicId), "geçici hata notu");
    return;
  }
  const n = (data?.auto_errors ?? 0) + 1;
  await must(db().from("topics").update({
    auto_errors: n,
    notes: `⚠ Otomatik hat hatası (${n}/${MAX_AUTO_ERRORS}): ${msg}`.slice(0, 1000),
  }).eq("id", topicId), "hata sayacı");
}

/** Kanal yalnızca short mu üretiyor? (settings.format = "shorts") */
const shortsOnly = (c?: Channel) => ((c?.settings ?? {}) as Record<string, unknown>).format === "shorts";

async function latestScript(topicId: string): Promise<FullScript | null> {
  const { data } = await db().from("scripts").select("*").eq("topic_id", topicId)
    .order("version", { ascending: false }).limit(1).maybeSingle();
  return (data as FullScript) ?? null;
}

/** Konu bazlı adımı yürütür; hata olursa sayaç artırır. */
async function onTopic(topicId: string, channel: string, action: string, fn: () => Promise<string | void>): Promise<StepResult> {
  // Panelin "Ajanlar" bölümü hangi konunun işlendiğini göstersin
  const { data: tt } = await db().from("topics").select("title").eq("id", topicId).maybeSingle();
  await announce(`[${channel}] ${action}${tt?.title ? ` — ${tt.title}` : ""}`);
  try {
    const detail = (await fn()) || undefined;
    return { idle: false, action, detail, topic_id: topicId, channel };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await bumpError(topicId, `${action}: ${msg}`);
    return { idle: false, action, topic_id: topicId, channel, error: msg };
  }
}

export async function advanceOnce(): Promise<StepResult> {
  const all = await activeChannels();
  if (!all.length) return { idle: true, action: "Otomatik pilot kapalı" };
  // Dini kanal kendi akışıyla ilerler (araştırma/doğrulama yok; içerik güvenilir kaynaklardan birebir)
  for (const rc of all.filter(isReligious)) {
    try {
      const r = await religiousStep(rc);
      if (r) {
        await announce(`[${rc.name}] ${r.action}`);
        return { idle: false, action: r.action, detail: r.detail, topic_id: r.topic_id, channel: rc.name };
      }
    } catch (e) {
      // Kaynak geçici olarak yanıt vermezse diğer kanalları bekletme; sonraki turda tekrar denenir
      await announce(`[${rc.name}] Dini içerik hazırlanamadı: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  const channels = all.filter((c) => !isReligious(c));
  if (!channels.length) return { idle: true, action: "Yapılacak iş yok — bugünkü kota doldu ya da bekleyen konu yok" };
  const chIds = channels.map((c) => c.id);
  const chName = (id: string) => channels.find((c) => c.id === id)?.name ?? "";

  // Senaryolu konularda en yeni önce: günlük video kotası güncel konuya gitsin (haber/spor eskiyor)
  const topicsIn = async (status: string, newestFirst = false) => {
    const { data } = await db().from("topics").select("id, channel_id, title, notes, auto_errors, status")
      .in("channel_id", chIds).eq("status", status).lt("auto_errors", MAX_AUTO_ERRORS)
      .order("approved_at", { ascending: !newestFirst, nullsFirst: false }).limit(newestFirst ? 100 : 5); // seslendirme kuyruğu birikince eski konular dışarıda kalmasın
    return data ?? [];
  };

  /* 0) Ses profili sonradan eklendiyse: sesi bekleyen hazır paketleri seslendirmeye geri al */
  if (await getVoiceProfile()) {
    await must(db().from("topics").update({ status: "scripted" })
      .eq("status", "ready").like("notes", "%Ses profili olmadığı için%"), "sesi bekleyen paketleri geri alma");
  }

  /* 0) "Seslendirme başarısız" diye hazıra düşen konu sonradan seslendirildiyse videoya devam etsin */
  {
    const { data: stale } = await db().from("topics").select("id").eq("status", "ready").like("notes", "⚠ Otomatik seslendirme%");
    for (const t of stale ?? []) {
      const s = await latestScript(t.id);
      if (!s) continue;
      const { data: vj } = await db().from("render_jobs").select("status").eq("kind", "voice").eq("script_id", s.id)
        .order("created_at", { ascending: false }).limit(1);
      if (vj?.[0] && vj[0].status !== "failed") {
        await must(db().from("topics").update({ status: "scripted", auto_errors: 0, notes: "🎙 Seslendirme yeniden denendi; video hattına alındı" })
          .eq("id", t.id), "konuyu hatta geri alma");
      }
    }
  }

  /* 1) Senaryosu yazılmış konuyu paket haline getir */
  for (const t of await topicsIn("scripted", true)) {
    const s = await latestScript(t.id);
    const ch = chName(t.channel_id);
    if (!s) {
      return onTopic(t.id, ch, "Senaryo yazılıyor", async () => { await stepScript(t.id); });
    }
    // Senaryo hedef süreye göre çok kısaysa (zayıf/yedek model) bir kez genişlettir
    const ch_ = channels.find((c) => c.id === t.channel_id);
    const targetWords = (ch_?.target_length_min ?? 8) * 140;
    // Yalnızca short kanalında uzun metin sadece bilgi kaynağı: genişletmeye gerek yok
    if (!shortsOnly(ch_) && s.version < 2 && (s.word_count ?? 0) < targetWords * 0.7) {
      return onTopic(t.id, ch, `Senaryo kısa (${s.word_count} kelime) → genişletiliyor`, async () => {
        await stepScript(t.id, [{
          type: "length", severity: "medium",
          fix: `Metin ${s.word_count} kelime; en az ${Math.round(targetWords * 0.9)} kelime olmalı. Yeni bilgi UYDURMA: ` +
            "doğrulanmış iddiaları derinleştir, bağlam/karşılaştırma/örnek ekle. Doğrulanmış listede olmayan istatistik varsa çıkar.",
        }]);
      });
    }
    if (!s.visual_plan?.length) {
      return onTopic(t.id, ch, "Görsel plan hazırlanıyor", async () => { await stepVisuals(s.id); });
    }
    const { data: shorts } = await db().from("shorts").select("id, seo").eq("script_id", s.id).order("created_at");
    if (!shorts?.length) {
      return onTopic(t.id, ch, "Shorts yazılıyor", async () => {
        const perVideo = Number((ch_?.settings as Record<string, unknown> | undefined)?.shorts_per_video ?? (shortsOnly(ch_) ? 3 : 1));
        const r = await stepShorts(s.id, Math.max(1, Math.min(perVideo, 5)));
        return `${r.shorts?.length ?? 0} short`;
      });
    }
    // Sadece short kanalında konu başına short sayısı eksikse tamamla (mevcutlarla aynı anı anlatmadan)
    const wantShorts = Number((ch_?.settings as Record<string, unknown> | undefined)?.shorts_per_video ?? 3);
    if (shortsOnly(ch_) && shorts.length < Math.min(wantShorts, 5)) {
      const { data: existing } = await db().from("shorts").select("title, hook").eq("script_id", s.id);
      return onTopic(t.id, ch, "Ek shorts yazılıyor", async () => {
        const r = await stepShorts(s.id, Math.min(wantShorts, 5) - shorts.length,
          (existing ?? []).map((x) => `${x.title} — ${x.hook ?? ""}`));
        return `${r.shorts?.length ?? 0} short eklendi`;
      });
    }
    if (!shortsOnly(ch_) && !(s.seo as { titles?: string[] })?.titles?.length) {
      return onTopic(t.id, ch, "SEO hazırlanıyor", async () => { await stepSeoLong(s.id); });
    }
    const noSeo = shorts.find((x) => !(x.seo as { titles?: string[] })?.titles?.length);
    if (noSeo) {
      return onTopic(t.id, ch, "Short SEO hazırlanıyor", async () => { await stepSeoShort(noSeo.id); });
    }
    const risk = s.risk as { risk_level?: string; issues?: unknown[]; summary?: string };
    if (!risk?.risk_level) {
      return onTopic(t.id, ch, "Risk kontrolü", async () => {
        const r = await stepRisk(s.id);
        return `risk: ${r.risk.risk_level}`;
      });
    }
    if (risk.risk_level === "high") {
      if (s.version < MAX_SCRIPT_VERSIONS) {
        return onTopic(t.id, ch, `Risk yüksek → senaryo düzeltiliyor (v${s.version + 1})`, async () => {
          await stepScript(t.id, risk.issues);
        });
      }
      await must(db().from("topics").update({
        status: "rejected", notes: `🤖 ${s.version} denemede risk düşürülemedi: ${risk.summary ?? ""}`.slice(0, 1000),
      }).eq("id", t.id), "riskli konuyu eleme");
      return { idle: false, action: "Riskli konu elendi", topic_id: t.id, channel: ch };
    }
    // Seslendirme öncesi yabancı isim/kısaltma okunuşları (IMDb → ay em di bi). Ses zaten bittiyse gereksiz.
    if ((s as { pronunciations?: unknown }).pronunciations == null) {
      const { data: vj } = await db().from("render_jobs").select("status").eq("kind", "voice").eq("script_id", s.id)
        .order("created_at", { ascending: false }).limit(1);
      if (!vj?.[0] || vj[0].status === "queued") {
        return onTopic(t.id, ch, "Okunuşlar çıkarılıyor", async () => {
          const r = await stepPronounce(s.id);
          return `${Object.keys(r.pronunciations).length} ifade`;
        });
      }
    }
    // Risk tamam → (ses profili varsa) senin sesinle seslendir → videoları render et → hazır
    const media = await advanceMedia(t, s, ch, risk, ch_);
    if (media === "wait") continue;      // worker'da iş sürüyor, diğer konulara geç
    return media;
  }

  /* 2) Doğrulanmış konunun senaryosu */
  for (const t of await topicsIn("verified")) {
    return onTopic(t.id, chName(t.channel_id), "Senaryo yazılıyor", async () => {
      const r = await stepScript(t.id);
      return `${r.script.word_count} kelime`;
    });
  }

  /* 3) Onaylı konuyu doğrula (doğrulamayı geçemeyen elenir) */
  for (const t of await topicsIn("approved")) {
    if (t.notes?.startsWith("⚠ Doğrulama geçmedi")) {
      await must(db().from("topics").update({ status: "rejected" }).eq("id", t.id), "doğrulanamayan konuyu eleme");
      // Kanalın bugünkü videosu boşa düşmesin: aynı gün yeniden araştırma yapılabilsin (günde en çok 3 araştırma)
      const ch = channels.find((c) => c.id === t.channel_id);
      if (ch) await setSetting(ch, { last_research_at: null });
      return { idle: false, action: "Doğrulanamayan konu elendi", detail: t.title, topic_id: t.id, channel: chName(t.channel_id) };
    }
    return onTopic(t.id, chName(t.channel_id), "İddialar doğrulanıyor", async () => {
      const r = await stepVerify(t.id);
      return r.passed ? `geçti (${r.claims?.length} iddia)` : `geçmedi: ${r.notes}`;
    });
  }

  /* 4) Editör: günlük kotaya göre bekleyen konulardan seç */
  const dayStart = istanbulDayStart().toISOString();
  for (const c of channels) {
    const settings = (c.settings ?? {}) as Record<string, unknown>;
    const quota = Number(settings.daily_videos ?? 1);
    // Doğrulamada elenen konu kotadan düşmez: sadece bugün onaylanıp hâlâ yaşayan konular sayılır
    const { count: todayCount } = await db().from("topics").select("id", { count: "exact", head: true })
      .eq("channel_id", c.id).gte("approved_at", dayStart).neq("status", "rejected");
    const left = quota - (todayCount ?? 0);
    if (left <= 0) continue;

    const { count: pendingCount } = await db().from("topics").select("id", { count: "exact", head: true })
      .eq("channel_id", c.id).eq("status", "pending");
    if (pendingCount) {
      await announce(`[${c.name}] Editör konuları değerlendiriyor`);
      try {
        const r = await stepEditor(c.id, left);
        // Hepsi reddedildiyse aynı gün yeniden araştırma yapılabilsin
        if (r.approved === 0) await setSetting(c, { last_research_at: null });
        return { idle: false, action: "Editör konu seçti", detail: `${r.approved} onay, ${r.rejected} ret`, channel: c.name };
      } catch (e) {
        return { idle: false, action: "Editör", channel: c.name, error: (e as Error).message.slice(0, 500) };
      }
    }

    /* 5) Bekleyen aday yoksa yeni araştırma (günde bir; hata olursa 1 saat sonra tekrar) */
    const last = settings.last_research_at ? new Date(String(settings.last_research_at)) : null;
    const lastTry = settings.last_research_try ? new Date(String(settings.last_research_try)).getTime() : 0;
    const researchedToday = last && last.toISOString() >= dayStart;
    if (researchedToday || Date.now() - lastTry < RESEARCH_RETRY_MS) continue;
    const today = dayStart.slice(0, 10);
    const runsToday = settings.research_day === today ? Number(settings.research_runs ?? 0) : 0;
    if (runsToday >= 3) continue; // aynı gün en çok 3 araştırma (Tavily kredisi)

    await setSetting(c, { last_research_try: new Date().toISOString(), research_day: today, research_runs: runsToday + 1 });
    await announce(`[${c.name}] Yeni konular araştırılıyor`);
    try {
      const r = await researchTopics(c.id, Number(settings.daily_topics ?? 4));
      await setSetting(c, { last_research_at: new Date().toISOString() });
      return { idle: false, action: "Yeni konular araştırıldı", detail: `${r.topics?.length ?? 0} aday`, channel: c.name };
    } catch (e) {
      return { idle: false, action: "Araştırma", channel: c.name, error: (e as Error).message.slice(0, 500) };
    }
  }

  return { idle: true, action: "Yapılacak iş yok — bugünkü kota doldu ya da bekleyen konu yok" };
}

async function setSetting(c: Channel, patch: Record<string, unknown>) {
  const { data } = await db().from("channels").select("settings").eq("id", c.id).single();
  const settings = { ...(data?.settings ?? {}), ...patch };
  await must(db().from("channels").update({ settings }).eq("id", c.id), "kanal ayarı");
  c.settings = settings;
}

/* ───────────── medya: seslendirme + render ───────────── */

async function advanceMedia(
  t: { id: string; title: string },
  s: FullScript,
  ch: string,
  risk: { risk_level?: string; summary?: string },
  channel?: Channel
): Promise<StepResult | "wait"> {
  const setReady = async (note: string) => {
    await must(db().from("topics").update({ status: "ready", notes: note.slice(0, 1000) }).eq("id", t.id), "konuyu hazır işaretleme");
  };

  const profile = await getVoiceProfile();
  if (!profile) {
    await setReady(`✅ Metinler hazır (risk: ${risk.risk_level}). 🎙 Ses profili olmadığı için seslendirme ve video seni bekliyor.`);
    return { idle: false, action: "Paket hazır (ses kaydı bekleniyor)", detail: t.title, topic_id: t.id, channel: ch };
  }

  // 1) Ses: tüm bölümler + shorts seslendirildi mi?
  const parts = [...(s.hook ? [-1] : []), ...s.sections.map((_, i) => i)];
  const [{ data: takes }, { data: shorts }] = await Promise.all([
    db().from("voice_takes").select("section_index").eq("script_id", s.id),
    db().from("shorts").select("id, audio_path").eq("script_id", s.id),
  ]);
  const have = new Set((takes ?? []).map((x) => x.section_index));
  const audioMissing = parts.some((i) => !have.has(i)) || (shorts ?? []).some((x) => !x.audio_path);

  const jobsFor = async (filter: { kind: string; script_id?: string; short_id?: string }) => {
    let q = db().from("render_jobs").select("id, status, attempts, error").eq("kind", filter.kind);
    if (filter.script_id) q = q.eq("script_id", filter.script_id);
    if (filter.short_id) q = q.eq("short_id", filter.short_id);
    const { data } = await q.order("created_at", { ascending: false }).limit(1);
    return data?.[0] ?? null;
  };

  if (shortsOnly(channel)) {
    const longVoiced = parts.every((i) => have.has(i)); // eski konu: uzun ses zaten bittiyse uzun video da çıksın
    const noAudio = (shorts ?? []).filter((x) => !x.audio_path);
    if (noAudio.length) {
      const scriptVoice = await jobsFor({ kind: "voice", script_id: s.id });
      if (scriptVoice && (scriptVoice.status === "queued" || scriptVoice.status === "rendering")) return "wait";
      const vjs = await Promise.all(noAudio.map((x) => jobsFor({ kind: "voice", short_id: x.id })));
      if (vjs.some((v) => v && (v.status === "queued" || v.status === "rendering"))) return "wait";
      const failed = vjs.filter((v) => v?.status === "failed");
      if (failed.length === noAudio.length && noAudio.length) {
        await setReady(`⚠ Shorts seslendirilemedi (${(failed[0]?.error ?? "").slice(0, 200)}).`);
        return { idle: false, action: "Short seslendirme başarısız", topic_id: t.id, channel: ch };
      }
      const toVoice = noAudio.filter((_, i) => !vjs[i]);
      if (toVoice.length) {
        await announce(`[${ch}] Shorts seslendirmeye alınıyor`);
        await must(db().from("render_jobs").insert(toVoice.map((x) => ({ kind: "voice", short_id: x.id }))), "short seslendirme kuyruğu");
        await kickWorker();
        return { idle: false, action: "Shorts senin sesinle seslendirmeye alındı", detail: `${toVoice.length} short · ${t.title}`, topic_id: t.id, channel: ch };
      }
    }
    const targets = [
      ...(longVoiced ? [{ kind: "long", script_id: s.id } as { kind: string; script_id?: string; short_id?: string }] : []),
      ...(shorts ?? []).filter((x) => x.audio_path).map((x) => ({ kind: "short", short_id: x.id })),
    ];
    const states = await Promise.all(targets.map(jobsFor));
    const toQueue = targets.filter((_, i) => !states[i]);
    if (toQueue.length) {
      await announce(`[${ch}] Shorts kurguya alınıyor`);
      await must(db().from("render_jobs").insert(toQueue), "short render kuyruğu");
      await kickWorker();
      return { idle: false, action: "Shorts kurguya alındı", detail: `${toQueue.length} video`, topic_id: t.id, channel: ch };
    }
    if (states.some((x) => x && (x.status === "queued" || x.status === "rendering"))) return "wait";
    const bad = states.filter((x) => x?.status === "failed").length;
    const okCount = states.length - bad;
    await setReady(bad
      ? `⚠ ${bad} short kurgulanamadı; ${okCount} short hazır. Risk: ${risk.risk_level}.`
      : `✅ ${okCount} short hazır — senin sesinle. Risk: ${risk.risk_level}. ${risk.summary ?? ""}`);
    return { idle: false, action: "Shorts hazır", detail: `${okCount} short · ${t.title}`, topic_id: t.id, channel: ch };
  }

  if (audioMissing) {
    const vj = await jobsFor({ kind: "voice", script_id: s.id });
    if (vj && (vj.status === "queued" || vj.status === "rendering")) return "wait";
    if (vj?.status === "failed") {
      await setReady(`⚠ Otomatik seslendirme başarısız (${(vj.error ?? "").slice(0, 200)}). Metinler hazır, sesi panelden kaydedebilirsin.`);
      return { idle: false, action: "Seslendirme başarısız → elle kayda bırakıldı", topic_id: t.id, channel: ch };
    }
    // Günlük video kotası: bu kanaldan bugün başka senaryo seslendirmeye girdiyse sıradaki güne kalsın
    const quota = Number((channel?.settings as Record<string, unknown> | undefined)?.daily_videos ?? 1);
    const { data: todays } = await db().from("render_jobs").select("script_id, scripts!inner(channel_id)")
      .eq("kind", "voice").gte("created_at", istanbulDayStart().toISOString())
      .eq("scripts.channel_id", channel?.id ?? "").neq("script_id", s.id);
    if (channel && new Set((todays ?? []).map((x) => x.script_id)).size >= quota) return "wait";
    await announce(`[${ch}] Seslendirme kuyruğa ekleniyor`);
    await enqueueVoice(s.id);
    return { idle: false, action: "Senin sesinle seslendirme kuyruğa eklendi", detail: t.title, topic_id: t.id, channel: ch };
  }

  // 2) Video: uzun video + her short
  const targets = [
    { kind: "long", script_id: s.id } as { kind: string; script_id?: string; short_id?: string },
    ...(shorts ?? []).map((x) => ({ kind: "short", short_id: x.id })),
  ];
  const states = await Promise.all(targets.map(jobsFor));
  const toQueue = targets.filter((_, i) => !states[i]);
  if (toQueue.length) {
    await announce(`[${ch}] Video render kuyruğa ekleniyor`);
    const { error } = await db().from("render_jobs").insert(toQueue);
    if (error) throw new Error(error.message);
    await kickWorker();
    return { idle: false, action: "Video render kuyruğa eklendi", detail: `${toQueue.length} video`, topic_id: t.id, channel: ch };
  }
  if (states.some((x) => x && (x.status === "queued" || x.status === "rendering"))) return "wait";

  const failed = states.filter((x) => x?.status === "failed").length;
  await setReady(
    failed
      ? `⚠ ${failed} video render edilemedi; diğerleri hazır. Risk: ${risk.risk_level}.`
      : `✅ Video hazır — senin sesinle seslendirildi. Risk: ${risk.risk_level}. ${risk.summary ?? ""}`
  );
  return { idle: false, action: failed ? "Videolar kısmen hazır" : "🎬 Video hazır", detail: t.title, topic_id: t.id, channel: ch };
}

/* ───────────── kilit: aynı anda tek adım (panel + cron çakışmasın) ───────────── */

const LOCK_TTL_SEC = 310; // Vercel maxDuration 300 + pay

export async function tryLock(): Promise<boolean> {
  const { data, error } = await db().rpc("autopilot_lock", { ttl_seconds: LOCK_TTL_SEC });
  if (error) throw new Error(`kilit: ${error.message}`);
  return data === true;
}

/** Kilit alınmış olmalı. Tek adımı çalıştırır, sonucu günlüğe yazar ve kilidi bırakır. */
export async function runStepHoldingLock(): Promise<StepResult> {
  announce = async (label) => {
    await db().from("autopilot_state").update({ running: label, updated_at: new Date().toISOString() }).eq("id", 1);
  };
  let result: StepResult;
  try {
    result = await advanceOnce();
  } catch (e) {
    result = { idle: false, action: "Otomatik pilot", error: (e as Error).message.slice(0, 500) };
  }
  const un = await db().rpc("autopilot_unlock", { entry: { ...result, at: new Date().toISOString() } });
  if (un.error) console.error("[autopilot] kilit bırakılamadı (TTL sonunda kendiliğinden açılır):", un.error.message);
  return result;
}

export async function getState() {
  const { data } = await db().from("autopilot_state").select("*").eq("id", 1).single();
  const running = !!data?.locked_until && new Date(data.locked_until) > new Date();
  return { running, current: running ? data?.running ?? "Başlıyor…" : null, log: (data?.log ?? []) as (StepResult & { at: string })[] };
}

/** Süre bütçesi içinde art arda adım çalıştırır (cron için). */
export async function advanceFor(budgetMs: number) {
  const started = Date.now();
  const log: StepResult[] = [];
  const MAX_STEPS = 15;
  while (Date.now() - started < budgetMs && log.length < MAX_STEPS) {
    // Emniyet: aynı konuda aynı işlem art arda tekrarlanıyorsa (ilerleme yok) dur
    const [a, b] = log.slice(-2);
    if (a && b && a.topic_id && a.topic_id === b.topic_id && a.action === b.action && !a.error && !b.error) {
      log.push({ idle: true, action: `Döngü koruması: "${a.action}" tekrarlandı, durduruldu`, topic_id: a.topic_id });
      break;
    }
    if (!(await tryLock())) {
      log.push({ idle: true, action: "Başka bir adım çalışıyor, sonraki turda devam" });
      break;
    }
    const r = await runStepHoldingLock();
    log.push(r);
    if (r.idle) break;
  }
  return log;
}
