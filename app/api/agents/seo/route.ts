import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getScript, getShort, getTopic, handle, HttpError, readJson } from "@/lib/http";
import type { VoiceTake } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z
  .object({ script_id: z.string().uuid().optional(), short_id: z.string().uuid().optional() })
  .refine((b) => b.script_id || b.short_id, "script_id veya short_id gerekli");

const Output = z.object({
  titles: z.array(z.string()).min(1),
  description: z.string(),
  tags: z.array(z.string()).default([]),
  hashtags: z.array(z.string()).default([]),
  chapters: z.array(z.object({ time: z.string(), label: z.string() })).optional(),
  thumbnail_text: z.string().optional(),
});

/** Bölüm başlangıç saniyeleri: kayıt varsa gerçek süreler, yoksa ~140 kelime/dk tahmini. */
function sectionStarts(
  hook: string | null,
  sections: { heading: string; text: string }[],
  takes: VoiceTake[]
) {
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

export const POST = handle(async (req) => {
  const body = await readJson(req, Body);

  if (body.short_id) {
    const short = await getShort(body.short_id);
    const topic = await getTopic(short.topic_id);
    const channel = await getChannel(topic.channel_id);
    const { data, usage } = await runAgent({
      agent: "seo",
      channel,
      topicId: topic.id,
      input: { kind: "short", title: short.title, text: short.text, sources: topic.sources },
      schema: Output,
      maxTokens: 4000,
    });
    const { error } = await db().from("shorts").update({ seo: data }).eq("id", short.id);
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true, seo: data, usage });
  }

  const script = await getScript(body.script_id!);
  const topic = await getTopic(script.topic_id);
  const channel = await getChannel(script.channel_id);
  const { data: takes } = await db().from("voice_takes").select("*").eq("script_id", script.id);

  const { data, usage } = await runAgent({
    agent: "seo",
    channel,
    topicId: topic.id,
    input: {
      kind: "long",
      title: script.title,
      hook: script.hook,
      sections: sectionStarts(script.hook, script.sections, (takes ?? []) as VoiceTake[]),
      summary: topic.summary,
      sources: topic.sources,
    },
    schema: Output,
    maxTokens: 5000,
  });
  if (!data.titles.length) throw new HttpError("SEO başlık üretmedi", 502);

  const { error } = await db().from("scripts").update({ seo: data }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, seo: data, usage });
});
