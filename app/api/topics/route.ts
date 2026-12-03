import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle, HttpError } from "@/lib/http";

export const dynamic = "force-dynamic";

// GET /api/topics?channel_id=...&status=pending
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const channelId = url.searchParams.get("channel_id");
  const status = url.searchParams.get("status");
  if (!channelId) throw new HttpError("channel_id gerekli");

  let q = db()
    .from("topics")
    .select("*")
    .eq("channel_id", channelId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (status && status !== "all") q = q.eq("status", status);

  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, topics: data });
});
