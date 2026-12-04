import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET: konu + iddialar + senaryolar
export async function GET(_req: Request, { params: p }: Ctx) {
  const params = await p;
  const [topic, claims, scripts] = await Promise.all([
    db().from("topics").select("*").eq("id", params.id).single(),
    db().from("claims").select("*").eq("topic_id", params.id).order("created_at"),
    db().from("scripts").select("*").eq("topic_id", params.id).order("version", { ascending: false }),
  ]);
  if (topic.error) return fail("Konu bulunamadı", 404);
  return NextResponse.json({
    ok: true,
    topic: topic.data,
    claims: claims.data ?? [],
    scripts: scripts.data ?? [],
  });
}

// PATCH: Onayla / Reddet
const Patch = z.object({
  action: z.enum(["approve", "reject", "reset"]),
  notes: z.string().max(1000).optional(),
});

export async function PATCH(req: Request, { params: p }: Ctx) {
  const params = await p;
  const parsed = Patch.safeParse(await req.json());
  if (!parsed.success) return fail(parsed.error.message);

  const status = { approve: "approved", reject: "rejected", reset: "pending" }[parsed.data.action];
  const update: Record<string, unknown> = { status };
  if (parsed.data.notes !== undefined) update.notes = parsed.data.notes;

  const { data, error } = await db().from("topics").update(update).eq("id", params.id).select().single();
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true, topic: data });
}
