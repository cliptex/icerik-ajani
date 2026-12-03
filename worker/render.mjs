// İçerik Ajanı — render + YouTube yükleme worker'ı
// GitHub Actions'ta çalışır (bkz. .github/workflows/worker.yml). Gereken: ffmpeg, Node 20+.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, PEXELS_API_KEY (ops.),
//      MAX_UPLOAD_MB (varsayılan 48 — Supabase Free limiti 50MB),
//      YOUTUBE_UPLOAD_ENABLED=true, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET

import { createClient } from "@supabase/supabase-js";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sb = process.env.SUPABASE_URL
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;
const BUCKET = "media";
const PEXELS = process.env.PEXELS_API_KEY;
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 48);
const TIME_BUDGET_MS = 45 * 60 * 1000;
const FONT = "DejaVu Sans";
const started = Date.now();

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ───────────── yardımcılar ───────────── */

function run(cmd, args, { quiet = true } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      if (code === 0) return resolve(out);
      reject(new Error(`${cmd} ${code}: ${err.slice(-1500)}`));
    });
    if (!quiet) p.stderr.pipe(process.stderr);
  });
}
const ffmpeg = (args) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

async function duration(file) {
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(out.trim());
}

async function download(storagePath, dest) {
  const { data, error } = await sb.storage.from(BUCKET).download(storagePath);
  if (error) throw new Error(`indirme ${storagePath}: ${error.message}`);
  await writeFile(dest, Buffer.from(await data.arrayBuffer()));
  return dest;
}

async function upload(storagePath, file, contentType) {
  const body = await readFile(file);
  const { error } = await sb.storage.from(BUCKET).upload(storagePath, body, { contentType, upsert: true });
  if (error) throw new Error(`yükleme ${storagePath}: ${error.message}`);
  return storagePath;
}

async function fetchFile(url, dest) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  await writeFile(dest, Buffer.from(await r.arrayBuffer()));
  return dest;
}

/* ───────────── stok video (Pexels) ───────────── */

const usedVideoIds = new Set();

async function pexelsClips(queries, orientation, want, dir) {
  if (!PEXELS) return [];
  const files = [];
  for (const q of queries) {
    if (files.length >= want) break;
    const u = `https://api.pexels.com/videos/search?${new URLSearchParams({
      query: q, orientation, size: "medium", per_page: "8",
    })}`;
    const r = await fetch(u, { headers: { Authorization: PEXELS } });
    if (!r.ok) { log("pexels", r.status, q); continue; }
    const { videos = [] } = await r.json();
    for (const v of videos) {
      if (files.length >= want) break;
      if (usedVideoIds.has(v.id) || v.duration < 3) continue;
      const target = orientation === "portrait" ? 1080 : 1920;
      const cands = (v.video_files || [])
        .filter((f) => f.file_type === "video/mp4" && f.width && f.height)
        .sort((a, b) =>
          Math.abs((orientation === "portrait" ? a.width : a.width) - target) -
          Math.abs((orientation === "portrait" ? b.width : b.width) - target));
      if (!cands[0]) continue;
      usedVideoIds.add(v.id);
      const dest = path.join(dir, `px-${v.id}.mp4`);
      try { await fetchFile(cands[0].link, dest); files.push({ file: dest, dur: v.duration }); }
      catch (e) { log("pexels indirme", e.message); }
      if (files.length >= 1) break; // her sorgudan 1 klip → çeşitlilik
    }
  }
  return files;
}

/* ───────────── altyazı (ASS) ───────────── */

function assTime(t) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = (t % 60).toFixed(2);
  return `${h}:${String(m).padStart(2, "0")}:${s.padStart(5, "0")}`;
}

function buildAss(segments, { w, h, vertical }) {
  const size = vertical ? 74 : 56;
  const marginV = vertical ? 520 : 70;
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${w}
PlayResY: ${h}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${FONT},${size},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${vertical ? 6 : 4},1,2,80,80,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const lines = [];
  let offset = 0;
  const per = vertical ? 4 : 7; // ekranda aynı anda kaç kelime
  for (const seg of segments) {
    const words = seg.text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const chunks = [];
    for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per).join(" "));
    const totalChars = chunks.reduce((n, c) => n + c.length, 0) || 1;
    let t = offset;
    for (const c of chunks) {
      const d = (c.length / totalChars) * seg.dur;
      const txt = c.replace(/[{}]/g, "").replace(/\\/g, "");
      lines.push(`Dialogue: 0,${assTime(t)},${assTime(t + d)},Sub,,0,0,0,,${vertical ? txt.toLocaleUpperCase("tr-TR") : txt}`);
      t += d;
    }
    offset += seg.dur;
  }
  return head + lines.join("\n") + "\n";
}

/* ───────────── segment görüntüsü ───────────── */

const MOOD = {
  tense: "eq=contrast=1.12:saturation=0.85",
  mysterious: "eq=contrast=1.08:brightness=-0.04:saturation=0.75",
  energetic: "eq=contrast=1.08:saturation=1.2",
  sad: "eq=saturation=0.6:brightness=-0.02",
  calm: "eq=saturation=0.95",
};

async function buildSegmentVideo(seg, { w, h, orientation, dir, i }) {
  const vf = (extra = "") =>
    `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=30,setsar=1,${MOOD[seg.mood] || MOOD.calm}${extra},format=yuv420p`;
  const out = path.join(dir, `seg-${i}.mp4`);
  const shotLen = orientation === "portrait" ? 3.5 : 5;
  const nShots = Math.max(1, Math.ceil(seg.dur / shotLen));
  const clips = await pexelsClips(seg.queries, orientation, Math.min(nShots, 6), dir);

  const shots = [];
  if (clips.length) {
    let remaining = seg.dur, k = 0;
    while (remaining > 0.05) {
      const c = clips[k % clips.length];
      const len = Math.min(shotLen, remaining);
      const startAt = Math.max(0, Math.min(c.dur - len - 0.2, (k * 1.7) % Math.max(1, c.dur - len)));
      const shot = path.join(dir, `shot-${i}-${k}.mp4`);
      // yavaş zoom (Ken Burns) ile hareket
      await ffmpeg(["-ss", startAt.toFixed(2), "-t", len.toFixed(3), "-i", c.file, "-an",
        "-vf", vf(`,zoompan=z='min(zoom+0.0006,1.08)':d=1:s=${w}x${h}:fps=30`),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", shot]);
      shots.push(shot);
      remaining -= len; k++;
    }
  } else {
    // Stok video yoksa: koyu arka plan + bölüm başlığı
    const tf = path.join(dir, `title-${i}.txt`);
    await writeFile(tf, seg.heading || "");
    const shot = path.join(dir, `shot-${i}-0.mp4`);
    await ffmpeg(["-f", "lavfi", "-i", `color=c=0x111827:s=${w}x${h}:d=${seg.dur.toFixed(3)}:r=30`,
      "-vf", `drawtext=font='${FONT}':textfile='${tf}':fontcolor=white:fontsize=${Math.round(h / 14)}:x=(w-text_w)/2:y=(h-text_h)/2,format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", shot]);
    shots.push(shot);
  }

  const list = path.join(dir, `shots-${i}.txt`);
  await writeFile(list, shots.map((s) => `file '${s}'`).join("\n"));
  let draw = "";
  if (seg.onScreen) {
    const tf = path.join(dir, `ost-${i}.txt`);
    await writeFile(tf, seg.onScreen);
    draw = `,drawtext=font='${FONT}':textfile='${tf}':fontcolor=white:fontsize=${Math.round(h / 16)}:box=1:boxcolor=black@0.55:boxborderw=24:x=(w-text_w)/2:y=h*0.12:enable='between(t,0.3,4.5)'`;
  }
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-t", seg.dur.toFixed(3),
    "-vf", `setpts=PTS-STARTPTS${draw},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", out]);
  return out;
}

/* ───────────── render ───────────── */

async function renderVideo(segments, { vertical, dir, thumbText }) {
  const w = vertical ? 1080 : 1920, h = vertical ? 1920 : 1080;
  const orientation = vertical ? "portrait" : "landscape";

  // 1) sesleri normalize et, süreleri ölç
  for (const [i, seg] of segments.entries()) {
    const wav = path.join(dir, `a-${i}.wav`);
    await ffmpeg(["-i", seg.audioFile, "-ac", "1", "-ar", "48000",
      "-af", "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.35",
      wav]);
    seg.wav = wav;
    seg.dur = await duration(wav);
  }
  const total = segments.reduce((n, s) => n + s.dur, 0);
  log(`toplam süre ${total.toFixed(1)} sn, ${segments.length} bölüm`);

  // 2) görüntü
  const segVideos = [];
  for (const [i, seg] of segments.entries()) {
    segVideos.push(await buildSegmentVideo(seg, { w, h, orientation, dir, i }));
    log(`bölüm ${i + 1}/${segments.length} hazır`);
  }

  // 3) birleştir + altyazı + loudnorm, boyut sınırına göre bitrate
  const vlist = path.join(dir, "videos.txt");
  await writeFile(vlist, segVideos.map((s) => `file '${s}'`).join("\n"));
  const alist = path.join(dir, "audios.txt");
  await writeFile(alist, segments.map((s) => `file '${s.wav}'`).join("\n"));
  const ass = path.join(dir, "subs.ass");
  await writeFile(ass, buildAss(segments, { w, h, vertical }));

  const totalKbps = Math.floor((MAX_MB * 8 * 1024 * 0.93) / total);
  const audioKbps = 128;
  let videoKbps = Math.min(vertical ? 6000 : 8000, totalKbps - audioKbps);
  let scale = "";
  if (!vertical && videoKbps < 1800) scale = ",scale=1280:720"; // dar bütçede 720p daha temiz görünür
  if (videoKbps < 300) throw new Error(`Video çok uzun: ${MAX_MB}MB limitine sığmıyor (MAX_UPLOAD_MB'yi artırın)`);

  const final = path.join(dir, "final.mp4");
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", vlist, "-f", "concat", "-safe", "0", "-i", alist,
    "-map", "0:v", "-map", "1:a",
    "-vf", `subtitles='${ass}'${scale}`,
    "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
    "-c:v", "libx264", "-preset", "medium", "-b:v", `${videoKbps}k`, "-maxrate", `${Math.round(videoKbps * 1.4)}k`,
    "-bufsize", `${videoKbps * 2}k`, "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", `${audioKbps}k`, "-movflags", "+faststart", "-shortest", final]);
  log(`final: ${(await stat(final)).size / 1e6 | 0} MB, video ${videoKbps}kbps`);

  // 4) kapak görseli (ilk bölümün 1. saniyesi + büyük yazı)
  const thumb = path.join(dir, "thumb.jpg");
  const tt = path.join(dir, "thumb.txt");
  await writeFile(tt, (thumbText || "").toLocaleUpperCase("tr-TR"));
  await ffmpeg(["-ss", "1", "-i", segVideos[0], "-frames:v", "1",
    "-vf", `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=contrast=1.15:saturation=1.25,` +
      (thumbText ? `drawtext=font='${FONT}':textfile='${tt}':fontcolor=yellow:fontsize=110:borderw=8:bordercolor=black:x=60:y=h-text_h-70` : "null"),
    "-q:v", "2", thumb]);

  return { final, thumb, total };
}

async function renderLong(job, dir) {
  const { data: script } = await sb.from("scripts").select("*").eq("id", job.script_id).single();
  const { data: takes } = await sb.from("voice_takes").select("*").eq("script_id", script.id);
  const plan = script.visual_plan || [];
  const parts = [
    ...(script.hook ? [{ idx: -1, heading: script.title, text: script.hook }] : []),
    ...script.sections.map((s, i) => ({ idx: i, heading: s.heading, text: s.text })),
  ];
  const segments = [];
  for (const p of parts) {
    const take = takes.find((t) => t.section_index === p.idx);
    if (!take) throw new Error(`bölüm ${p.idx} için ses yok`);
    const vp = plan.find((x) => x.index === p.idx) || {};
    segments.push({
      ...p,
      audioFile: await download(take.audio_path, path.join(dir, `in-${p.idx}${path.extname(take.audio_path)}`)),
      queries: vp.queries?.length ? vp.queries : ["cinematic landscape"],
      onScreen: vp.on_screen_text || "",
      mood: vp.mood || "calm",
    });
  }
  return renderVideo(segments, { vertical: false, dir, thumbText: script.seo?.thumbnail_text });
}

async function renderShort(job, dir) {
  const { data: short } = await sb.from("shorts").select("*").eq("id", job.short_id).single();
  const { data: script } = await sb.from("scripts").select("visual_plan, seo").eq("id", short.script_id).single();
  const fallback = (script?.visual_plan || []).flatMap((v) => v.queries).slice(0, 4);
  const segments = [{
    idx: 0, heading: short.title, text: short.text,
    audioFile: await download(short.audio_path, path.join(dir, `in-short${path.extname(short.audio_path)}`)),
    queries: short.broll_queries?.length ? short.broll_queries : fallback,
    onScreen: "", mood: "energetic",
  }];
  return renderVideo(segments, { vertical: true, dir, thumbText: short.seo?.thumbnail_text });
}

async function processJob(job) {
  const dir = await mkdtemp(path.join(tmpdir(), "render-"));
  log(`iş ${job.id} (${job.kind}) başladı, deneme ${job.attempts}`);
  try {
    const { final, thumb, total } = job.kind === "long" ? await renderLong(job, dir) : await renderShort(job, dir);
    const base = `renders/${job.id}`;
    await upload(`${base}/video.mp4`, final, "video/mp4");
    await upload(`${base}/thumb.jpg`, thumb, "image/jpeg");
    await sb.from("render_jobs").update({
      status: "done", video_path: `${base}/video.mp4`, thumbnail_path: `${base}/thumb.jpg`,
      duration_sec: Math.round(total * 100) / 100, error: null,
    }).eq("id", job.id);
    log(`iş ${job.id} tamam`);
  } catch (e) {
    log(`iş ${job.id} HATA`, e.message);
    await sb.from("render_jobs").update({
      status: job.attempts < 3 ? "queued" : "failed", error: e.message.slice(0, 4000),
    }).eq("id", job.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ───────────── YouTube yükleme ───────────── */

async function accessToken(refresh_token) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token, grant_type: "refresh_token",
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`token yenilenemedi: ${JSON.stringify(j).slice(0, 200)}`);
  return j.access_token;
}

async function publishItem(item) {
  const dir = await mkdtemp(path.join(tmpdir(), "pub-"));
  try {
    const { data: acc } = await sb.from("youtube_accounts").select("*").eq("channel_id", item.channel_id).maybeSingle();
    if (!acc) throw new Error("Bu kanal için YouTube bağlı değil (Ayarlar → YouTube bağla)");
    const { data: job } = await sb.from("render_jobs").select("*").eq("id", item.render_job_id).single();
    const { data: channel } = await sb.from("channels").select("settings").eq("id", item.channel_id).single();

    // Klon (TTS) ses kullanıldıysa YouTube'a "sentetik içerik" beyanı
    let synthetic = false;
    if (job.script_id && !job.short_id) {
      const { data: t } = await sb.from("voice_takes").select("source").eq("script_id", job.script_id);
      synthetic = (t || []).some((x) => x.source === "tts");
    } else if (job.short_id) {
      const { data: s } = await sb.from("shorts").select("audio_source").eq("id", job.short_id).single();
      synthetic = s?.audio_source === "tts";
    }

    const token = await accessToken(acc.refresh_token);
    const video = await download(job.video_path, path.join(dir, "v.mp4"));
    const size = (await stat(video)).size;
    const future = item.scheduled_at && new Date(item.scheduled_at) > new Date();

    const meta = {
      snippet: {
        title: item.title, description: item.description, tags: item.tags,
        categoryId: String(channel?.settings?.youtube_category_id || "22"),
        defaultLanguage: "tr", defaultAudioLanguage: "tr",
      },
      status: {
        privacyStatus: future ? "private" : item.privacy,
        ...(future ? { publishAt: new Date(item.scheduled_at).toISOString() } : {}),
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: synthetic,
      },
    };

    const init = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": String(size),
        },
        body: JSON.stringify(meta),
      }
    );
    if (!init.ok) throw new Error(`YouTube init ${init.status}: ${(await init.text()).slice(0, 400)}`);
    const put = await fetch(init.headers.get("location"), {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(size) },
      body: await readFile(video),
    });
    const res = await put.json();
    if (!put.ok || !res.id) throw new Error(`YouTube yükleme ${put.status}: ${JSON.stringify(res).slice(0, 400)}`);
    log(`YouTube yüklendi: ${res.id}`);

    if (job.thumbnail_path && item.platform === "youtube") {
      const thumb = await download(job.thumbnail_path, path.join(dir, "t.jpg"));
      const tr = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${res.id}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
        body: await readFile(thumb),
      });
      if (!tr.ok) log("kapak yüklenemedi (kanal doğrulaması gerekebilir):", tr.status);
    }

    await sb.from("publish_queue").update({ status: "published", youtube_video_id: res.id, error: null }).eq("id", item.id);
    if (item.topic_id && !item.short_id) await sb.from("topics").update({ status: "published" }).eq("id", item.topic_id);
  } catch (e) {
    log(`yayın ${item.id} HATA`, e.message);
    await sb.from("publish_queue").update({ status: "failed", error: e.message.slice(0, 4000) }).eq("id", item.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ───────────── ana döngü ───────────── */

async function main() {
  // takılı kalmış işleri geri al (90 dk'dan eski 'rendering')
  await sb.from("render_jobs").update({ status: "queued" })
    .eq("status", "rendering").lt("updated_at", new Date(Date.now() - 90 * 60e3).toISOString());

  while (Date.now() - started < TIME_BUDGET_MS) {
    const { data, error } = await sb.rpc("claim_render_job");
    if (error) throw new Error(`claim: ${error.message}`);
    const job = Array.isArray(data) ? data[0] : data;
    if (!job) break;
    await processJob(job);
  }

  if (process.env.YOUTUBE_UPLOAD_ENABLED === "true") {
    const { data: items } = await sb.from("publish_queue").select("*")
      .eq("status", "queued").in("platform", ["youtube", "youtube_shorts"]).order("created_at").limit(5);
    for (const item of items || []) {
      if (Date.now() - started > TIME_BUDGET_MS) break;
      await publishItem(item);
    }
  }
  log("bitti");
}

export { renderVideo, buildAss };

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
