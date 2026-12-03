import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getScript, handle, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({
  script_id: z.string().uuid(),
  count: z.number().int().min(1).max(6).default(3),
});

const Output = z.object({
  shorts: z
    .array(
      z.object({
        title: z.string().min(3),
        hook: z.string().default(""),
        text: z.string().min(20),
        duration_sec: z.coerce.number().int().optional(),
        broll_queries: z.array(z.string()).default([]),
      })
    )
    .min(1),
});

export const POST = handle(async (req) => {
  const { script_id, count } = await readJson(req, Body);
  const script = await getScript(script_id);
  const channel = await getChannel(script.channel_id);

  const { data, usage } = await runAgent({
    agent: "shorts",
    channel,
    topicId: script.topic_id,
    input: { count, title: script.title, hook: script.hook, sections: script.sections },
    schema: Output,
    maxTokens: 6000,
    webSearch: false, // sadece senaryodaki bilgi kullanılır
  });

  const { data: shorts, error } = await db()
    .from("shorts")
    .insert(
      data.shorts.slice(0, count).map((s) => ({
        script_id: script.id,
        topic_id: script.topic_id,
        title: s.title.slice(0, 100),
        hook: s.hook,
        text: s.text,
        duration_sec: s.duration_sec ?? Math.round(s.text.split(/\s+/).length / 2.3),
        broll_queries: s.broll_queries.slice(0, 5),
      }))
    )
    .select();
  if (error) throw new Error(error.message);

  return NextResponse.json({ ok: true, shorts, usage });
});
