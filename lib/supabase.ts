import "server-only";
import { createClient, SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** Sunucu tarafı Supabase istemcisi (service role). Asla client component'te kullanma. */
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY eksik");
  client = createClient(url, key, { auth: { persistSession: false } });
  return client;
}

/** Yazma sonucunu kontrol eder: hata varsa yutmak yerine bağlamıyla fırlatır (sessiz hata olmasın). */
export async function must<T extends { error: { message: string } | null }>(op: PromiseLike<T>, what: string): Promise<T> {
  const res = await op;
  if (res.error) throw new Error(`DB ${what}: ${res.error.message}`);
  return res;
}
