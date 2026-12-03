import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

const secret = () => process.env.OAUTH_STATE_SECRET || process.env.CRON_SECRET || "dev";

export function signState(channelId: string) {
  const mac = createHmac("sha256", secret()).update(channelId).digest("hex").slice(0, 32);
  return `${channelId}.${mac}`;
}

export function verifyState(state: string): string | null {
  const [id, mac] = state.split(".");
  if (!id || !mac) return null;
  const expected = createHmac("sha256", secret()).update(id).digest("hex").slice(0, 32);
  return mac.length === expected.length && timingSafeEqual(Buffer.from(mac), Buffer.from(expected)) ? id : null;
}

export function redirectUri(req: Request) {
  return process.env.GOOGLE_REDIRECT_URI || `${new URL(req.url).origin}/api/youtube/callback`;
}
