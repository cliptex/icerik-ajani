/**
 * Konu temizliği ve yayın akışı (her cron turunda çalışır, ucuzdur).
 *
 *  - Elenen konular silinir; YALNIZCA editörün günlük onay kotası yüzünden elediği konular kalır
 *    (iyi konulardır, "Adaylara geri al" ile kullanılabilir).
 *  - Hazır olup 2 günden uzun süre "Yüklendi" işaretlenmeyen konu, dosyalarıyla birlikte silinir.
 *  - "Yüklendi" işaretlenen konunun dosyaları (video, kapak, ses) silinir; konu "Yayında"ya geçer (kayıt kalır).
 *  - Silinen konu başlıkları kanalın past_titles listesine yazılır: editör aynı konuyu tekrar önermesin.
 */
import { db, must } from "./supabase";
import { completeEnding } from "./steps";

const BUCKET = "media";
const READY_TTL_MS = 2 * 24 * 3600e3;

/** Editörün "onay sınırı / kota doldu" gerekçesiyle eledikleri (silinmez). */
export const isQuotaReject = (notes: string | null | undefined) =>
  /onay\s*(sınır|limit|kota)|max[_ ]?approve|kontenjan|kota(sı)?\s*(dol|sınır|aş)|onay kotası/i.test(notes ?? "");

async function rememberTitles(rows: { channel_id: string; title: string }[]) {
  const byCh = new Map<string, string[]>();
  for (const r of rows) byCh.set(r.channel_id, [...(byCh.get(r.channel_id) ?? []), r.title]);
  for (const [chId, titles] of byCh) {
    const { data: ch } = await db().from("channels").select("settings").eq("id", chId).single();
    const settings = (ch?.settings ?? {}) as Record<string, unknown>;
    const past = [...titles, ...((settings.past_titles as string[] | undefined) ?? [])];
    await must(db().from("channels").update({ settings: { ...settings, past_titles: [...new Set(past)].slice(0, 300) } })
      .eq("id", chId), "geçmiş başlıkları kaydetme");
  }
}

/** Konunun depodaki tüm dosyaları (video, kapak, bölüm sesleri, short sesi). */
export async function topicFiles(topicId: string): Promise<string[]> {
  const { data: scripts } = await db().from("scripts").select("id").eq("topic_id", topicId);
  const sids = (scripts ?? []).map((s) => s.id);
  if (!sids.length) return [];
  const { data: shorts } = await db().from("shorts").select("id, audio_path").in("script_id", sids);
  const shIds = (shorts ?? []).map((s) => s.id);
  const [{ data: jobs1 }, { data: jobs2 }, { data: takes }] = await Promise.all([
    db().from("render_jobs").select("video_path, thumbnail_path").in("script_id", sids),
    shIds.length ? db().from("render_jobs").select("video_path, thumbnail_path").in("short_id", shIds) : Promise.resolve({ data: [] }),
    db().from("voice_takes").select("audio_path").in("script_id", sids),
  ]);
  const paths = [
    ...[...(jobs1 ?? []), ...(jobs2 ?? [])].flatMap((j) => [j.video_path, j.thumbnail_path]),
    ...(takes ?? []).map((t) => t.audio_path),
    ...(shorts ?? []).map((s) => s.audio_path),
  ].filter((p): p is string => typeof p === "string" && p.length > 0);
  return [...new Set(paths)];
}

export async function deleteFiles(paths: string[]) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db().storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`dosya silme: ${error.message}`);
  }
}

/** Konuyu dosyalarıyla birlikte tamamen siler. */
export async function deleteTopic(topic: { id: string; channel_id: string; title: string }) {
  await deleteFiles(await topicFiles(topic.id));
  await rememberTitles([topic]);
  await must(db().from("topics").delete().eq("id", topic.id), "konu silme");
}

/** "Yüklendi": dosyaları sil, konuyu yayında olarak işaretle (kayıt ve başlık kalır). */
export async function markUploaded(topicId: string) {
  await deleteFiles(await topicFiles(topicId));
  const { data: scripts } = await db().from("scripts").select("id").eq("topic_id", topicId);
  const sids = (scripts ?? []).map((s) => s.id);
  if (sids.length) {
    // Silinen dosyalara işaret eden kayıtları temizle (panel kırık bağlantı göstermesin)
    await must(db().from("voice_takes").delete().in("script_id", sids), "ses kayıtlarını temizleme");
    await must(db().from("render_jobs").update({ video_path: null, thumbnail_path: null }).in("script_id", sids), "render yollarını temizleme");
    const { data: shorts } = await db().from("shorts").select("id").in("script_id", sids);
    const shIds = (shorts ?? []).map((s) => s.id);
    if (shIds.length) {
      await must(db().from("render_jobs").update({ video_path: null, thumbnail_path: null }).in("short_id", shIds), "short yollarını temizleme");
      await must(db().from("shorts").update({ audio_path: null }).in("id", shIds), "short sesini temizleme");
    }
  }
  await must(db().from("topics").update({
    status: "published", publish_state: "uploaded", uploaded_at: new Date().toISOString(), remind_at: null,
  }).eq("id", topicId), "yüklendi işaretleme");
}

/** İstanbul saatine göre hatırlatma zamanı: 17:00'den önce işaretlenirse 19:00, sonra 1 saat sonra. */
export function remindTime(now = new Date()): Date {
  const ist = new Date(now.getTime() + 3 * 3600e3); // UTC+3, yaz saati yok
  const h = ist.getUTCHours();
  if (h < 17) {
    const t = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 19 - 3, 0));
    return t;
  }
  return new Date(now.getTime() + 3600e3);
}

export async function cleanupTopics(): Promise<string[]> {
  const out: string[] = [];
  // 1) Kota dışı nedenlerle elenenler
  const { data: rejected } = await db().from("topics").select("id, channel_id, title, notes").eq("status", "rejected").limit(500);
  const drop = (rejected ?? []).filter((t) => !isQuotaReject(t.notes));
  if (drop.length) {
    for (const t of drop) await deleteFiles(await topicFiles(t.id));
    await rememberTitles(drop);
    await must(db().from("topics").delete().in("id", drop.map((t) => t.id)), "elenenleri silme");
    out.push(`${drop.length} elenen konu silindi`);
  }
  // 2) 2 günden eski, "Yüklendi" işaretlenmemiş hazır konular
  const cutoff = new Date(Date.now() - READY_TTL_MS).toISOString();
  const { data: stale } = await db().from("topics").select("id, channel_id, title")
    .eq("status", "ready").lt("ready_at", cutoff).limit(50);
  for (const t of stale ?? []) {
    try { await deleteTopic(t); out.push(`süresi dolan hazır konu silindi: ${t.title}`); }
    catch (e) { out.push(`silinemedi (${t.title}): ${(e as Error).message}`); }
  }
  return out;
}

/** Zamanı gelen "Yüklenecek" hatırlatmalarını gönderir. */
export async function sendDueReminders(push: (title: string, body: string, url: string) => Promise<number>): Promise<string[]> {
  const out: string[] = [];
  const { data: due } = await db().from("topics").select("id, title, ready_at, reminded_at")
    .eq("status", "ready").eq("publish_state", "planned").lte("remind_at", new Date().toISOString()).limit(20);
  for (const t of due ?? []) {
    const left = t.ready_at ? Math.max(0, Math.round((new Date(t.ready_at).getTime() + READY_TTL_MS - Date.now()) / 3600e3)) : null;
    const sent = await push("Bugün yüklenecek video", `${t.title}${left !== null ? ` — ${left} saat içinde yüklenmezse silinecek` : ""}`, "/konular?tab=ready");
    // Ertesi sabah 10:00'da (İstanbul) bir kez daha hatırlat; sonra son hatırlatma silinmeden 3 saat önce
    const next = t.reminded_at ? null : nextMorning();
    await must(db().from("topics").update({ reminded_at: new Date().toISOString(), remind_at: next?.toISOString() ?? null }).eq("id", t.id), "hatırlatma kaydı");
    out.push(`hatırlatma (${sent} cihaz): ${t.title}`);
  }
  return out;
}

function nextMorning(now = new Date()): Date {
  const ist = new Date(now.getTime() + 3 * 3600e3);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, 10 - 3, 0));
}

/**
 * Bir shortu baştan seslendirip kurgulatmak için sıfırlar: eski ses/video/kapak dosyaları silinir,
 * metnin yarım sonu düzeltilir, konu hatta (scripted) geri alınır; otomatik pilot yeniden üretir.
 */
export async function redoShort(shortId: string): Promise<string> {
  const { data: sh } = await db().from("shorts").select("id, text, audio_path, topic_id, script_id").eq("id", shortId).maybeSingle();
  if (!sh) return `short yok: ${shortId}`;
  const { data: jobs } = await db().from("render_jobs").select("id, status, video_path, thumbnail_path").eq("short_id", shortId);
  if ((jobs ?? []).some((j) => j.status === "rendering")) return `şu an işleniyor, atlandı: ${shortId}`;
  await deleteFiles([sh.audio_path, ...(jobs ?? []).flatMap((j) => [j.video_path, j.thumbnail_path])]
    .filter((p): p is string => typeof p === "string" && p.length > 0));
  await must(db().from("render_jobs").delete().eq("short_id", shortId), "eski short işlerini silme");
  const { data: script } = await db().from("scripts").select("channel_id").eq("id", sh.script_id).maybeSingle();
  const { data: ch } = script ? await db().from("channels").select("settings").eq("id", script.channel_id).maybeSingle() : { data: null };
  let text = completeEnding(sh.text);
  if ((ch?.settings as Record<string, unknown> | undefined)?.format === "shorts") {
    text = text.replace(/\s*[^.!?]*uzun video[^.!?]*[.!?]\s*$/i, "").trim() || text;
  }
  await must(db().from("shorts").update({ text, audio_path: null, audio_source: null }).eq("id", shortId), "short sıfırlama");
  if (sh.topic_id) {
    await must(db().from("topics").update({ status: "scripted", auto_errors: 0, notes: "Short yeniden seslendirilip kurgulanıyor" })
      .eq("id", sh.topic_id).in("status", ["ready", "scripted"]), "konuyu hatta alma");
  }
  return `yeniden üretime alındı: ${shortId}`;
}

/** app_settings.redo_shorts listesindeki shortları sıfırlar (toplu yeniden üretim; cron her turda birkaçını işler). */
export async function processRedoQueue(limit = 8): Promise<string[]> {
  const { data } = await db().from("app_settings").select("value").eq("key", "redo_shorts").maybeSingle();
  const ids = Array.isArray(data?.value) ? (data!.value as string[]) : [];
  if (!ids.length) return [];
  const out: string[] = [];
  for (const id of ids.slice(0, limit)) out.push(await redoShort(id));
  await must(db().from("app_settings").upsert({ key: "redo_shorts", value: ids.slice(limit) }), "yeniden üretim kuyruğu");
  return out;
}
