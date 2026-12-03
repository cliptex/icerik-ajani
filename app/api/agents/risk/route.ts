import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getScript, handle, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ script_id: z.string().uuid() });

const Output = z.object({
  risk_level: z.enum(["low", "medium", "high"]),
  monetization_ok: z.boolean(),
  summary: z.string().optional().default(""),
  issues: z
    .array(
      z.object({
        type: z.string(),
        severity: z.string(),
        where: z.string().optional(),
        excerpt: z.string().optional(),
        fix: z.string().optional(),
      })
    )
    .default([]),
});

export const POST = handle(async (req) => {
  const { script_id } = await readJson(req, Body);
  const script = await getScript(script_id);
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
      title: script.title,
      full_text: script.full_text,
      seo: script.seo,
      shorts: (shorts ?? []).map((s, i) => ({ n: i + 1, title: s.title, text: s.text, seo: s.seo })),
      claims: claims ?? [],
    },
    schema: Output,
    maxTokens: 6000,
  });

  const { error } = await db().from("scripts").update({ risk: data }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, risk: data, usage });
});
