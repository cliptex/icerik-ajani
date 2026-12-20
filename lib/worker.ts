import "server-only";
import { dispatchKaggleIfNeeded } from "./kaggle";

/**
 * Yeni iş kuyruğa girince Kaggle işçisini hemen başlatır (30 dakikalık cron'u beklemeden).
 * İşçi zaten çalışıyorsa bir şey yapmaz. Hata işi durdurmaz: cron bir sonraki turda yine dener.
 */
export async function kickWorker(): Promise<boolean> {
  try {
    const msg = await dispatchKaggleIfNeeded();
    return Boolean(msg);
  } catch {
    return false; // bilinçli best-effort: cron yedekte
  }
}
