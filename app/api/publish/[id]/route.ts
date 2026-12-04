import { NextResponse } from "next/server";
import { z } from "zod";
import { db, must } from "@/lib/supabase";
import { fail } from "@/lib/http";

const Body = z.object({
  action: z.enum(["cancel", "mark_published", "retry"]),
  youtube_video_id: z.string().max(20).optional(),
});

// Elle yükleme yapıldıysa "yayınlandı" işaretle, iptal et ya da tekrar dene
export async function PATCH(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail(parsed.error.message);
  const { action, youtube_video_id } = parsed.data;

  const update =
    action === "cancel"
      ? { status: "cancelled" }
      : action === "retry"
        ? { status: "queued", error: null }
        : { status: "published", youtube_video_id: youtube_video_id ?? null };

  const { data, error } = await db().from("publish_queue").update(update).eq("id", params.id).select().single();
  if (error) return fail(error.message, 500);

  if (action === "mark_published" && data.topic_id && !data.short_id) {
    await must(db().from("topics").update({ status: "published" }).eq("id", data.topic_id), "konuyu yayınlandı işaretleme");
  }
  return NextResponse.json({ ok: true, item: data });
}
