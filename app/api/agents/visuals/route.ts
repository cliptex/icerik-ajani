import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getScript, handle, readJson } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ script_id: z.string().uuid() });

const Output = z.object({
  plan: z
    .array(
      z.object({
        index: z.number().int(),
        queries: z.array(z.string()).min(1),
        on_screen_text: z.string().optional().default(""),
        mood: z.string().optional().default("calm"),
      })
    )
    .min(1),
});

export const POST = handle(async (req) => {
  const { script_id } = await readJson(req, Body);
  const script = await getScript(script_id);
  const channel = await getChannel(script.channel_id);

  const { data, usage } = await runAgent({
    agent: "visuals",
    channel,
    topicId: script.topic_id,
    input: {
      hook: script.hook,
      sections: script.sections.map((s, i) => ({ index: i, heading: s.heading, text: s.text, visual_notes: s.visual_notes })),
    },
    schema: Output,
    maxTokens: 5000,
    webSearch: false,
  });

  const plan = data.plan.sort((a, b) => a.index - b.index);
  const { error } = await db().from("scripts").update({ visual_plan: plan }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, plan, usage });
});
