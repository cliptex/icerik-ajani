import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getTopic, handle, HttpError } from "@/lib/http";
import type { Claim } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ topic_id: z.string().uuid() });

const Output = z.object({
  title: z.string().min(3),
  hook: z.string().default(""),
  sections: z
    .array(z.object({ heading: z.string(), text: z.string(), visual_notes: z.string().optional() }))
    .min(1),
  full_text: z.string().min(50),
  est_duration_sec: z.coerce.number().int().optional(),
});

export const POST = handle(async (req) => {
  const parsed = Body.safeParse(await req.json());
  if (!parsed.success) throw new HttpError(parsed.error.message);

  const topic = await getTopic(parsed.data.topic_id);
  if (!["verified", "scripted"].includes(topic.status)) {
    throw new HttpError(`Senaryo için konu doğrulanmış olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);

  // Sadece verified + disputed iddialar senaryoya girer; false/unverifiable asla
  const { data: claimRows, error: cErr } = await db()
    .from("claims")
    .select("*")
    .eq("topic_id", topic.id)
    .in("verdict", ["verified", "disputed"]);
  if (cErr) throw new Error(cErr.message);
  const claims = (claimRows ?? []) as Claim[];
  if (!claims.some((c) => c.verdict === "verified")) {
    throw new HttpError("Doğrulanmış iddia yok; önce verify çalıştırın", 409);
  }

  const { data, usage } = await runAgent({
    agent: "script",
    channel,
    input: {
      title: topic.title,
      angle: topic.angle,
      summary: topic.summary,
      claims: claims.map((c) => ({ claim: c.claim, verdict: c.verdict, evidence: c.evidence })),
    },
    schema: Output,
    topicId: topic.id,
    maxTokens: 16000,
  });

  const { data: last } = await db()
    .from("scripts")
    .select("version")
    .eq("topic_id", topic.id)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const wordCount = data.full_text.trim().split(/\s+/).length;

  const { data: script, error } = await db()
    .from("scripts")
    .insert({
      topic_id: topic.id,
      channel_id: channel.id,
      version: (last?.version ?? 0) + 1,
      title: data.title,
      hook: data.hook,
      sections: data.sections,
      full_text: data.full_text,
      word_count: wordCount,
      est_duration_sec: data.est_duration_sec ?? Math.round((wordCount / 140) * 60),
    })
    .select()
    .single();
  if (error) throw new Error(error.message);

  await db().from("topics").update({ status: "scripted" }).eq("id", topic.id);

  return NextResponse.json({ ok: true, script, usage });
});
