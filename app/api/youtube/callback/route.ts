import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { redirectUri, verifyState } from "@/lib/oauth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const back = (msg: string) => NextResponse.redirect(`${u.origin}/settings?youtube=${encodeURIComponent(msg)}`);

  const channelId = verifyState(u.searchParams.get("state") || "");
  const code = u.searchParams.get("code");
  if (!channelId || !code) return back(u.searchParams.get("error") || "geçersiz istek");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(req),
      grant_type: "authorization_code",
    }),
  });
  const tokens = (await tokenRes.json()) as { access_token?: string; refresh_token?: string; error?: string };
  if (!tokens.refresh_token) return back(tokens.error || "refresh_token alınamadı");

  // Hangi YouTube kanalı bağlandı?
  const me = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  }).then((r) => r.json() as Promise<{ items?: { id: string; snippet: { title: string } }[] }>);
  const yt = me.items?.[0];

  const { error } = await db().from("youtube_accounts").upsert({
    channel_id: channelId,
    refresh_token: tokens.refresh_token,
    youtube_channel_id: yt?.id ?? null,
    youtube_title: yt?.snippet.title ?? null,
  });
  return back(error ? error.message : `bağlandı: ${yt?.snippet.title ?? "kanal"}`);
}
