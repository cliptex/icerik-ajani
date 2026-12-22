import "server-only";
import { lintSeo } from "./youtube-rules";
import { z } from "zod";
import { runAgent } from "./agent";
import { db, must } from "./supabase";
import { getChannel, getScript, getShort, getTopic, HttpError } from "./http";
import type { Claim, VoiceTake } from "./types";

/* Her ajan adımı burada: hem panel butonları (route'lar) hem otomatik pilot bunları çağırır. */

const Src = z.object({ title: z.string().optional(), url: z.string().url() });

/* ───────────── verify ───────────── */

const VerifyOut = z.object({
  topic_ok: z.boolean(),
  notes: z.string().optional().default(""),
  claims: z
    .array(
      z.object({
        claim: z.string().min(3),
        verdict: z.enum(["verified", "disputed", "false", "unverifiable"]),
        confidence: z.coerce.number().min(0).max(1).optional(),
        evidence: z.string().optional().default(""),
        sources: z.array(Src).default([]),
      })
    )
    .min(1),
});

export async function stepVerify(topicId: string) {
  const topic = await getTopic(topicId);
  if (!["approved", "verified"].includes(topic.status)) {
    throw new HttpError(`Doğrulama için konu onaylı olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);
  const { data, usage } = await runAgent({
    agent: "verify",
    channel,
    topicId: topic.id,
    input: { title: topic.title, angle: topic.angle, summary: topic.summary, why_now: topic.why_now, sources: topic.sources },
    schema: VerifyOut,
    maxTokens: 8000,
  });

  await must(db().from("claims").delete().eq("topic_id", topic.id), "eski iddiaları silme");
  const { data: claims, error } = await db()
    .from("claims")
    .insert(
      data.claims.map((c) => ({
        topic_id: topic.id, claim: c.claim, verdict: c.verdict,
        confidence: c.confidence ?? null, evidence: c.evidence, sources: c.sources,
      }))
    )
    .select();
  if (error) throw new Error(error.message);

  const verifiedCount = data.claims.filter((c) => c.verdict === "verified").length;
  const falseCount = data.claims.filter((c) => c.verdict === "false").length;
  const passed = data.topic_ok && verifiedCount >= 2 && falseCount === 0;

  await must(
    db().from("topics").update({
      status: passed ? "verified" : "approved",
      notes: passed ? data.notes : `⚠ Doğrulama geçmedi: ${data.notes}`,
    }).eq("id", topic.id),
    "doğrulama sonucunu kaydetme"
  );

  return { passed, claims, notes: data.notes, usage };
}

/* ───────────── script ───────────── */

const ScriptOut = z.object({
  title: z.string().min(3),
  hook: z.string().default(""),
  sections: z.array(z.object({ heading: z.string(), text: z.string(), visual_notes: z.string().optional() })).min(1),
  full_text: z.string().min(50),
  est_duration_sec: z.coerce.number().int().optional(),
});

/** reviseNotes: risk ajanının bulduğu sorunlar — yeni versiyon bunları düzelterek yazılır. */
export async function stepScript(topicId: string, reviseNotes?: unknown) {
  const topic = await getTopic(topicId);
  if (!["verified", "scripted", "ready"].includes(topic.status)) {
    throw new HttpError(`Senaryo için konu doğrulanmış olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);

  const { data: claimRows, error: cErr } = await db()
    .from("claims").select("*").eq("topic_id", topic.id).in("verdict", ["verified", "disputed"]);
  if (cErr) throw new Error(cErr.message);
  const claims = (claimRows ?? []) as Claim[];
  if (!claims.some((c) => c.verdict === "verified")) throw new HttpError("Doğrulanmış iddia yok; önce verify çalıştırın", 409);

  const { data: last } = await db()
    .from("scripts").select("version, full_text").eq("topic_id", topic.id)
    .order("version", { ascending: false }).limit(1).maybeSingle();

  const { data, usage } = await runAgent({
    agent: "script",
    channel,
    topicId: topic.id,
    input: {
      title: topic.title,
      angle: topic.angle,
      summary: topic.summary,
      claims: claims.map((c) => ({ claim: c.claim, verdict: c.verdict, evidence: c.evidence })),
      ...(reviseNotes
        ? { revise: { previous_text: last?.full_text, issues_to_fix: reviseNotes,
            instruction: "Önceki metni bu sorunları tamamen giderecek şekilde yeniden yaz." } }
        : {}),
    },
    schema: ScriptOut,
    maxTokens: 16000,
  });

  const wordCount = data.full_text.trim().split(/\s+/).length;
  const { data: script, error } = await db()
    .from("scripts")
    .insert({
      topic_id: topic.id, channel_id: channel.id, version: (last?.version ?? 0) + 1,
      title: data.title, hook: data.hook, sections: data.sections, full_text: data.full_text,
      word_count: wordCount, est_duration_sec: data.est_duration_sec ?? Math.round((wordCount / 140) * 60),
    })
    .select()
    .single();
  if (error) throw new Error(error.message);

  await must(db().from("topics").update({ status: "scripted" }).eq("id", topic.id), "konu durumu (scripted)");
  return { script, usage };
}

/* ───────────── visuals ───────────── */

const VisualsOut = z.object({
  plan: z.array(z.object({
    index: z.number().int(),
    queries: z.array(z.string()).min(1),
    entities: z.array(z.string()).optional().default([]).transform((a) => a.map((x) => x.trim()).filter(Boolean).slice(0, 4)),
    on_screen_text: z.string().optional().default(""),
    mood: z.string().optional().default("calm"),
  })).min(1),
});

export async function stepVisuals(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data, usage } = await runAgent({
    agent: "visuals",
    channel,
    topicId: script.topic_id,
    input: {
      hook: script.hook,
      sections: script.sections.map((s, i) => ({ index: i, heading: s.heading, text: s.text, visual_notes: s.visual_notes })),
    },
    schema: VisualsOut,
    maxTokens: 5000,
    webSearch: false,
  });
  const plan = data.plan.sort((a, b) => a.index - b.index);
  const { error } = await db().from("scripts").update({ visual_plan: plan }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { plan, usage };
}

/* ───────────── shorts ───────────── */

const ShortsOut = z.object({
  shorts: z.array(z.object({
    title: z.string().min(3),
    hook: z.string().default(""),
    on_screen_text: z.string().optional(),
    text: z.string().min(20),
    duration_sec: z.coerce.number().int().optional(),
    broll_queries: z.array(z.string()).default([]),
    entities: z.array(z.string()).default([]),
  })).min(1),
});

/** Yarım bırakılmış son cümleyi ("… Warcraft dizisi...") at: short cümle ortasında bitmesin. */
export function completeEnding(text: string): string {
  const t = text.trim();
  if (!/(\.\.\.|…)\s*$/.test(t) && /[.!?]["'”’)]?\s*$/.test(t)) return t;
  const body = t.replace(/(\.\.\.|…)\s*$/, "");
  const cut = Math.max(body.lastIndexOf(". "), body.lastIndexOf("! "), body.lastIndexOf("? "));
  // Son tam cümleye kadar kes (metnin en az %60'ı kalıyorsa); yoksa sonu noktayla kapat
  if (cut > body.length * 0.6) return body.slice(0, cut + 1).trim();
  return body.replace(/[,;:\s]+$/, "") + ".";
}

export async function stepShorts(scriptId: string, count = 3, avoid: string[] = []) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data, usage } = await runAgent({
    agent: "shorts",
    channel,
    topicId: script.topic_id,
    input: {
      count, title: script.title, hook: script.hook, sections: script.sections,
      ...(avoid.length ? { avoid } : {}),
      ...(((channel.settings ?? {}) as Record<string, unknown>).format === "shorts" ? { standalone: true } : {}),
    },
    schema: ShortsOut,
    maxTokens: 6000,
    webSearch: false,
  });
  const { data: shorts, error } = await db()
    .from("shorts")
    .insert(
      data.shorts.slice(0, count).map((s) => ({
        script_id: script.id, topic_id: script.topic_id, title: s.title.slice(0, 100), hook: s.hook, text: completeEnding(s.text),
        on_screen_text: s.on_screen_text?.trim().split(/\s+/).slice(0, 5).join(" ") || null,
        duration_sec: s.duration_sec ?? Math.round(s.text.split(/\s+/).length / 2.3),
        broll_queries: s.broll_queries.slice(0, 5),
        entities: s.entities.map((e) => e.trim()).filter(Boolean).slice(0, 3),
      }))
    )
    .select();
  if (error) throw new Error(error.message);
  return { shorts, usage };
}

/* ───────────── seo ───────────── */

const SeoOut = z.object({
  titles: z.array(z.string()).min(1),
  description: z.string(),
  tags: z.array(z.string()).default([]),
  hashtags: z.array(z.string()).default([]),
  chapters: z.array(z.object({ time: z.string(), label: z.string() })).optional(),
  thumbnail_text: z.string().optional(),
  thumbnail_highlight: z.string().optional(),
  thumbnail_tag: z.string().optional(),
});

function sectionStarts(hook: string | null, sections: { heading: string; text: string }[], takes: VoiceTake[]) {
  const dur = (idx: number, text: string) => {
    const t = takes.find((x) => x.section_index === idx);
    return t?.duration_sec ? Number(t.duration_sec) : (text.split(/\s+/).length / 140) * 60;
  };
  let t = dur(-1, hook || "");
  return sections.map((s, i) => {
    const start = Math.round(t);
    t += dur(i, s.text);
    return { heading: s.heading, start_sec: start };
  });
}

export async function stepSeoLong(scriptId: string) {
  const script = await getScript(scriptId);
  const topic = await getTopic(script.topic_id);
  const channel = await getChannel(script.channel_id);
  const { data: takes } = await db().from("voice_takes").select("*").eq("script_id", script.id);
  const { data, usage } = await runAgent({
    agent: "seo",
    channel,
    topicId: topic.id,
    input: {
      kind: "long", title: script.title, hook: script.hook,
      sections: sectionStarts(script.hook, script.sections, (takes ?? []) as VoiceTake[]),
      summary: topic.summary, sources: topic.sources,
    },
    schema: SeoOut,
    maxTokens: 5000,
  });
  const { error } = await db().from("scripts").update({ seo: lintSeo(data, "long") }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { seo: data, usage };
}

export async function stepSeoShort(shortId: string) {
  const short = await getShort(shortId);
  const topic = await getTopic(short.topic_id);
  const channel = await getChannel(topic.channel_id);
  const { data, usage } = await runAgent({
    agent: "seo",
    channel,
    topicId: topic.id,
    input: { kind: "short", title: short.title, text: short.text, sources: topic.sources },
    schema: SeoOut,
    maxTokens: 4000,
    webSearch: false, // short SEO'su için aramaya gerek yok, kotayı koru
  });
  const { error } = await db().from("shorts").update({ seo: lintSeo(data, "short") }).eq("id", short.id);
  if (error) throw new Error(error.message);
  return { seo: data, usage };
}

/* ───────────── risk ───────────── */

const RiskOut = z.object({
  risk_level: z.enum(["low", "medium", "high"]),
  monetization_ok: z.boolean(),
  summary: z.string().optional().default(""),
  issues: z.array(z.object({
    type: z.string(), severity: z.string(), where: z.string().optional(),
    excerpt: z.string().optional(), fix: z.string().optional(),
  })).default([]),
});

export async function stepRisk(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const [{ data: claims }, { data: shorts }] = await Promise.all([
    db().from("claims").select("claim, verdict").eq("topic_id", script.topic_id),
    db().from("shorts").select("id, title, text, seo").eq("script_id", script.id),
  ]);
  const { data, usage } = await runAgent({
    agent: "risk",
    channel,
    topicId: script.topic_id,
    input: {
      title: script.title, full_text: script.full_text, seo: script.seo,
      shorts: (shorts ?? []).map((s, i) => ({ n: i + 1, title: s.title, text: s.text, seo: s.seo })),
      claims: claims ?? [],
    },
    schema: RiskOut,
    maxTokens: 6000,
  });
  const { error } = await db().from("scripts").update({ risk: data }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { risk: data, usage };
}

/* ───────────── okunuş (seslendirme öncesi) ───────────── */

const PronounceOut = z.object({ pronunciations: z.record(z.string(), z.string()).default({}) });

/** Yabancı isim/kısaltmaların Türkçe okunuşunu çıkarır; yalnızca seslendirmeye uygulanır (altyazı değişmez). */
export async function stepPronounce(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data: shorts } = await db().from("shorts").select("text").eq("script_id", script.id);
  const text = [script.hook ?? "", script.full_text ?? "", ...(shorts ?? []).map((x) => x.text)].join("\n\n");
  const { data, usage } = await runAgent({
    agent: "pronounce", channel, topicId: script.topic_id,
    input: { text }, schema: PronounceOut, maxTokens: 3000, webSearch: false,
  });
  // Metinde gerçekten geçen, makul uzunluktaki anahtarlar kalsın (model uydurmasın / tüm cümleyi yazmasın)
  const clean = Object.fromEntries(Object.entries(data.pronunciations)
    .filter(([k, v]) => k.trim().length >= 2 && k.length <= 60 && v.trim() && v.length <= 80 && text.includes(k)
      && !/\d|\./.test(k) && v.toLocaleLowerCase("tr") !== k.toLocaleLowerCase("tr"))
    .map(([k, v]) => [k.trim(), v.trim()]));
  await must(db().from("scripts").update({ pronunciations: clean }).eq("id", script.id), "okunuş kaydı");
  return { pronunciations: clean, usage };
}

/* ───────────── editör (konu seçimi) ───────────── */

const EditorOut = z.object({
  decisions: z.array(z.object({
    id: z.string(),
    decision: z.enum(["approve", "reject"]),
    reason: z.string().default(""),
  })),
});

/** Bekleyen konuları değerlendirir; en iyi `maxApprove` tanesini onaylar, zayıfları reddeder. */
export async function stepEditor(channelId: string, maxApprove: number) {
  const channel = await getChannel(channelId);
  const [{ data: pending }, { data: recent }] = await Promise.all([
    db().from("topics").select("id, title, angle, summary, why_now, score, sources")
      .eq("channel_id", channelId).eq("status", "pending").order("score", { ascending: false }).limit(15),
    db().from("topics").select("title, status").eq("channel_id", channelId)
      .in("status", ["approved", "verified", "scripted", "ready", "published"])
      .order("created_at", { ascending: false }).limit(30),
  ]);
  if (!pending?.length) return { approved: 0, rejected: 0, usage: null };

  const { data, usage } = await runAgent({
    agent: "editor",
    channel,
    input: {
      max_approve: maxApprove,
      pending,
      recent_titles: (recent ?? []).map((r) => r.title),
    },
    schema: EditorOut,
    maxTokens: 4000,
    webSearch: false,
  });

  const ids = new Set(pending.map((p) => p.id));
  let approved = 0, rejected = 0;
  for (const d of data.decisions) {
    if (!ids.has(d.id)) continue; // modelin uydurduğu id'leri yok say
    const approve = d.decision === "approve" && approved < maxApprove;
    await must(db().from("topics").update({
      status: approve ? "approved" : "rejected",
      notes: `🤖 Editör: ${d.reason}`.slice(0, 1000),
    }).eq("id", d.id), "editör kararı");
    approve ? approved++ : rejected++;
  }
  return { approved, rejected, usage };
}
