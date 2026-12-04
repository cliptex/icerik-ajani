import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail, getScript } from "@/lib/http";
import { assertPath, removeFiles } from "@/lib/storage";

const Body = z.object({
  section_index: z.number().int().min(-1),
  path: z.string(),
  duration_sec: z.number().positive().optional(),
});

// Bir bölümün ses kaydını kaydet (aynı bölüm için eskisinin yerine geçer)
export async function POST(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  try {
    const b = Body.parse(await req.json());
    assertPath(b.path);
    if (!b.path.startsWith(`takes/${params.id}/`)) return fail("Yol bu senaryoya ait değil");
    const script = await getScript(params.id);
    if (b.section_index >= script.sections.length) return fail("Bölüm yok");

    const { data: old } = await db()
      .from("voice_takes")
      .select("audio_path")
      .eq("script_id", params.id)
      .eq("section_index", b.section_index)
      .maybeSingle();

    const { data, error } = await db()
      .from("voice_takes")
      .upsert(
        {
          script_id: params.id,
          section_index: b.section_index,
          audio_path: b.path,
          source: "recorded",
          duration_sec: b.duration_sec ?? null,
        },
        { onConflict: "script_id,section_index" }
      )
      .select()
      .single();
    if (error) return fail(error.message, 500);
    if (old?.audio_path && old.audio_path !== b.path) await removeFiles([old.audio_path]);
    return NextResponse.json({ ok: true, take: data });
  } catch (e) {
    return fail((e as Error).message, 400);
  }
}

// Kaydı sil
export async function DELETE(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const idx = Number(new URL(req.url).searchParams.get("section_index"));
  const { data } = await db()
    .from("voice_takes")
    .delete()
    .eq("script_id", params.id)
    .eq("section_index", idx)
    .select("audio_path");
  await removeFiles((data ?? []).map((d) => d.audio_path));
  return NextResponse.json({ ok: true });
}
