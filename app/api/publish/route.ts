import { NextResponse } from "next/server";
import { validChapters } from "@/lib/youtube-rules";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { getScript, getShort, handle, HttpError, readJson } from "@/lib/http";
import { kickWorker } from "@/lib/worker";
import type { Seo } from "@/lib/types";

const Body = z.object({
  render_job_id: z.string().uuid(),
  title: z.string().min(3).max(100).optional(),
  privacy: z.enum(["private", "unlisted", "public"]).default("private"),
  scheduled_at: z.string().datetime().optional(),
});

// Yayın kuyruğuna ekler. Risk "high" ise engeller.
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);

  const { data: job } = await db().from("render_jobs").select("*").eq("id", b.render_job_id).single();
  if (!job) throw new HttpError("Render bulunamadı", 404);
  if (job.status !== "done") throw new HttpError("Video henüz hazır değil", 409);

  const short = job.short_id ? await getShort(job.short_id) : null;
  const script = await getScript(short ? short.script_id : job.script_id);

  const risk = script.risk as { risk_level?: string };
  if (!risk?.risk_level) throw new HttpError("Önce risk kontrolünü çalıştır", 409);
  if (risk.risk_level === "high") throw new HttpError("Risk yüksek — sorunları düzeltmeden yayınlanamaz", 409);

  const seo = (short ? short.seo : script.seo) as Partial<Seo>;
  if (!seo?.titles?.length) throw new HttpError("Önce SEO ajanını çalıştır", 409);

  // Bölümler YouTube kurallarına göre doğrulanır (00:00, ≥3, ≥10 sn); geçersizse hiç eklenmez
  const chapters = validChapters(seo.chapters, job.duration_sec ?? undefined);
  const credits = ((seo as { image_credits?: { title: string; author: string; license: string; source: string }[] }).image_credits ?? []).slice(0, 25);
  const description = [
    seo.description ?? "",
    !short && chapters.length ? "\n" + chapters.map((c) => `${c.time} ${c.label}`).join("\n") : "",
    seo.hashtags?.length ? "\n" + seo.hashtags.join(" ") : "",
    "\nStok görüntüler: Pexels / Pixabay",
    // Wikimedia Commons lisansları (CC BY / BY-SA) atıf ister: eser adı, yazar, lisans, kaynak
    credits.length ? "Fotoğraflar:\n" + credits.map((c) => `• ${c.title} — ${c.author} (${c.license}) ${c.source}`).join("\n") : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4900);

  const { data, error } = await db()
    .from("publish_queue")
    .insert({
      channel_id: script.channel_id,
      topic_id: script.topic_id,
      script_id: script.id,
      short_id: short?.id ?? null,
      render_job_id: job.id,
      platform: short ? "youtube_shorts" : "youtube",
      title: (b.title || seo.titles[0]).slice(0, 100),
      description,
      tags: seo.tags ?? [],
      seo,
      risk,
      privacy: b.privacy,
      scheduled_at: b.scheduled_at ?? null,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);

  const kicked = process.env.YOUTUBE_UPLOAD_ENABLED === "true" ? await kickWorker() : false;
  return NextResponse.json({ ok: true, item: data, kicked });
});
