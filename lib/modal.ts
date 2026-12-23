import "server-only";
import { ModalClient, type Image } from "modal";
import { db } from "./supabase";

/**
 * Modal worker: seslendirme (Chatterbox, GPU), Whisper temizliği, ffmpeg kurgu ve kapak.
 * Kuyrukta iş varsa Modal'da GPU'lu bir Sandbox açılır; worker/render.mjs işleri bitirip boş kalınca kendini kapatır.
 * Anahtarlar: MODAL_TOKEN_ID, MODAL_TOKEN_SECRET (Vercel env). app_settings.worker_mode = "modal" iken çalışır.
 */
const APP_NAME = "icerik-ajani-worker";
const SANDBOX_NAME = "worker";
const REPO = process.env.GITHUB_REPO || "cliptex/icerik-ajani";
// İmaj katmanları değişince artır (bağımlılık / model sürümü)
const IMAGE_REV = "1";

export const modalConfigured = () => Boolean(process.env.MODAL_TOKEN_ID && process.env.MODAL_TOKEN_SECRET);

function imageSpec(client: ModalClient): Image {
  return client.images
    .fromRegistry("python:3.11-slim")
    .dockerfileCommands([
      `RUN echo rev-${IMAGE_REV} && apt-get update -qq && apt-get install -y -qq ffmpeg git curl xz-utils ca-certificates fonts-dejavu-core > /dev/null && rm -rf /var/lib/apt/lists/*`,
      "RUN curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz | tar -xJ -C /opt && ln -s /opt/node-v22.12.0-linux-x64/bin/node /usr/local/bin/node && ln -s /opt/node-v22.12.0-linux-x64/bin/npm /usr/local/bin/npm && ln -s /opt/node-v22.12.0-linux-x64/bin/npx /usr/local/bin/npx",
    ])
    .dockerfileCommands([
      "RUN pip install --no-cache-dir -q chatterbox-tts==0.1.7 soundfile faster-whisper",
    ])
    .dockerfileCommands([
      "ENV HF_HOME=/opt/hf",
      // Modelleri imaja göm: her çalıştırmada yeniden indirilmesin
      `RUN python -c "from chatterbox.mtl_tts import ChatterboxMultilingualTTS; ChatterboxMultilingualTTS.from_pretrained(device='cpu')" && python -c "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8')"`,
    ]);
}

/** İşçinin gerçekten alabileceği iş sayısı (ses değişimi beklerken bekletilen seslendirmeler sayılmaz). */
export async function claimableJobs(): Promise<number> {
  const { data: hold } = await db().from("app_settings").select("value").eq("key", "voice_hold").maybeSingle();
  let q = db().from("render_jobs").select("id", { count: "exact", head: true }).eq("status", "queued").lt("attempts", 3);
  if (hold?.value === true) q = q.or("kind.neq.voice,and(script_id.is.null,short_id.is.null)");
  const { count } = await q;
  return count ?? 0;
}

async function setStatus(value: Record<string, unknown>) {
  // bilinçli best-effort: durum kaydı panel içindir, iş akışını durdurmasın
  await db().from("app_settings").upsert({ key: "modal_status", value: { at: new Date().toISOString(), ...value } });
}

/** Hazır imaj (önceden kurulduysa kimliğiyle; değilse kurar, 200 sn'de bitmezse sonraki turda devam eder). */
async function readyImage(client: ModalClient): Promise<Image | null> {
  const { data } = await db().from("app_settings").select("value").eq("key", "modal_image").maybeSingle();
  const saved = data?.value as { id?: string; rev?: string } | undefined;
  if (saved?.id && saved.rev === IMAGE_REV) {
    try { return await client.images.fromId(saved.id); } catch { /* silinmişse yeniden kur */ }
  }
  const app = await client.apps.fromName(APP_NAME, { createIfMissing: true });
  await setStatus({ status: "IMAGE_BUILDING" });
  const built = await Promise.race([
    imageSpec(client).build(app),
    new Promise<null>((r) => setTimeout(() => r(null), 200_000)),
  ]);
  if (!built) return null; // katmanlar Modal tarafında önbelleğe alınır; bir sonraki tur kaldığı yerden sürer
  await db().from("app_settings").upsert({ key: "modal_image", value: { id: built.imageId, rev: IMAGE_REV, at: new Date().toISOString() } });
  return built;
}

/** Kuyrukta iş varsa ve çalışan worker yoksa Modal'da GPU'lu worker başlatır. */
export async function dispatchModalIfNeeded(): Promise<string | null> {
  if (!modalConfigured()) return null;
  const { data: mode } = await db().from("app_settings").select("value").eq("key", "worker_mode").maybeSingle();
  if (mode?.value !== "modal") return null;

  const count = await claimableJobs();
  if (!count) return null;

  const client = new ModalClient();
  try {
    // Zaten çalışan worker varsa ikincisini açma
    try {
      const sb = await client.sandboxes.fromName(APP_NAME, SANDBOX_NAME);
      if ((await sb.poll()) === null) {
        await setStatus({ status: "RUNNING", sandbox: sb.sandboxId, queued: count });
        return `Modal çalışıyor (${count} iş sırada)`;
      }
    } catch { /* NotFound: çalışan yok */ }

    const image = await readyImage(client);
    if (!image) return "Modal imajı hazırlanıyor (ilk kurulum birkaç tur sürebilir)";

    const app = await client.apps.fromName(APP_NAME, { createIfMissing: true });
    const env: Record<string, string> = {};
    for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "PIXABAY_API_KEY", "PEXELS_API_KEY", "TMDB_API_KEY", "GEMINI_API_KEY"]) {
      if (process.env[k]) env[k] = process.env[k]!;
    }
    const secret = await client.secrets.fromObject(env);
    const sb = await client.sandboxes.create(app, image, {
      name: SANDBOX_NAME,
      gpu: "T4",
      cpu: 4,
      memoryMiB: 16384,
      timeoutMs: 3 * 3600e3,
      secrets: [secret],
      env: {
        WORKER_CLOUD: "1", PYTHON: "python", ASR_CLEAN: "1", IDLE_EXIT_MIN: "8", WORKER_INTERVAL_SEC: "30",
        MAX_UPLOAD_MB: "48", TIME_BUDGET_MIN: "170", TTS_COOLDOWN_SEC: "0", HF_HOME: "/opt/hf", TQDM_DISABLE: "1",
      },
      command: ["bash", "-lc",
        `git clone -q --depth 1 https://github.com/${REPO} /opt/repo && cd /opt/repo/worker && npm ci --omit=dev --no-audit --no-fund -s && node render.mjs --loop`],
    });
    await setStatus({ status: "STARTED", sandbox: sb.sandboxId, queued: count });
    return `Modal başlatıldı (GPU T4, ${count} iş)`;
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    await setStatus({ status: "ERROR", error: msg });
    return `Modal hatası: ${msg}`;
  } finally {
    client.close?.();
  }
}
