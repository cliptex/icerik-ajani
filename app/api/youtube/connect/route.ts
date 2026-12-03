import { NextResponse } from "next/server";
import { redirectUri, signState } from "@/lib/oauth";

export const dynamic = "force-dynamic";

// GET /api/youtube/connect?channel_id=... → Google izin ekranı
export async function GET(req: Request) {
  const channelId = new URL(req.url).searchParams.get("channel_id");
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!channelId || !clientId) {
    return NextResponse.json({ ok: false, error: "channel_id veya GOOGLE_CLIENT_ID eksik" }, { status: 400 });
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(req),
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ].join(" "),
    state: signState(channelId),
  });
  return NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}
