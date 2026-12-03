import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent";
import { db } from "@/lib/supabase";
import { getChannel, getTopic, handle, HttpError } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ topic_id: z.string().uuid() });

const Output = z.object({
  topic_ok: z.boolean(),
  notes: z.string().optional().default(""),
  claims: z
    .array(
      z.object({
        claim: z.string().min(3),
        verdict: z.enum(["verified", "disputed", "false", "unverifiable"]),
        confidence: z.coerce.number().min(0).max(1).optional(),
        evidence: z.string().optional().default(""),
        sources: z.array(z.object({ title: z.string().optional(), url: z.string().url() })).default([]),
      })
    )
    .min(1),
});

export const POST = handle(async (req) => {
  const parsed = Body.safeParse(await req.json());
  if (!parsed.success) throw new HttpError(parsed.error.message);

  const topic = await getTopic(parsed.data.topic_id);
  if (!["approved", "verified"].includes(topic.status)) {
    throw new HttpError(`Doğrulama için konu onaylı olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);

  const { data, usage } = await runAgent({
    agent: "verify",
    channel,
    input: {
      title: topic.title,
      angle: topic.angle,
      summary: topic.summary,
      why_now: topic.why_now,
      sources: topic.sources,
    },
    schema: Output,
    topicId: topic.id,
    maxTokens: 8000,
  });

  // Yeniden doğrulamada eski iddiaları temizle
  await db().from("claims").delete().eq("topic_id", topic.id);

  const { data: claims, error } = await db()
    .from("claims")
    .insert(
      data.claims.map((c) => ({
        topic_id: topic.id,
        claim: c.claim,
        verdict: c.verdict,
        confidence: c.confidence ?? null,
        evidence: c.evidence,
        sources: c.sources,
      }))
    )
    .select();
  if (error) throw new Error(error.message);

  const verifiedCount = data.claims.filter((c) => c.verdict === "verified").length;
  const passed = data.topic_ok && verifiedCount > 0;

  // Geçerse 'verified'; geçmezse 'approved' kalır ve not düşülür (panelde görünür)
  await db()
    .from("topics")
    .update({
      status: passed ? "verified" : "approved",
      notes: passed ? data.notes : `⚠ Doğrulama geçmedi: ${data.notes}`,
    })
    .eq("id", topic.id);

  return NextResponse.json({ ok: true, passed, claims, notes: data.notes, usage });
});
