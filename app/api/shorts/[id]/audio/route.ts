import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { assertPath, removeFiles } from "@/lib/storage";

const Body = z.object({ path: z.string(), duration_sec: z.number().positive().optional() });

export async function POST(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  try {
    const b = Body.parse(await req.json());
    assertPath(b.path);
    if (!b.path.startsWith(`shorts/${params.id}/`)) return fail("Yol bu short'a ait değil");
    const { data: old } = await db().from("shorts").select("audio_path").eq("id", params.id).single();
    const { error } = await db()
      .from("shorts")
      .update({
        audio_path: b.path,
        audio_source: "recorded",
        ...(b.duration_sec ? { duration_sec: Math.round(b.duration_sec) } : {}),
      })
      .eq("id", params.id);
    if (error) return fail(error.message, 500);
    if (old?.audio_path && old.audio_path !== b.path) await removeFiles([old.audio_path]);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail((e as Error).message, 400);
  }
}
