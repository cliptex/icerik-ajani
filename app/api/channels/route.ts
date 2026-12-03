import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const { data, error } = await db().from("channels").select("*").order("name");
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, channels: data });
});
