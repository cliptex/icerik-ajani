import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";

const Patch = z.object({
  name: z.string().min(2).optional(),
  niche: z.string().min(2).optional(),
  audience: z.string().nullable().optional(),
  tone: z.string().nullable().optional(),
  target_length_min: z.number().int().min(1).max(60).optional(),
  banned_topics: z.array(z.string()).optional(),
  preferred_sources: z.array(z.string()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(), // mevcut ayarlarla birleştirilir
});

export async function PATCH(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const parsed = Patch.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail(parsed.error.message);
  const { settings, ...rest } = parsed.data;

  const update: Record<string, unknown> = { ...rest };
  if (settings) {
    const { data: cur } = await db().from("channels").select("settings").eq("id", params.id).single();
    update.settings = { ...(cur?.settings ?? {}), ...settings };
  }
  const { data, error } = await db().from("channels").update(update).eq("id", params.id).select().single();
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true, channel: data });
}
