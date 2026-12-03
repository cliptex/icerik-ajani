import "server-only";

/**
 * Google Gemini sağlayıcısı (ücretsiz katman kullanılabilir).
 * Web araması = "Grounding with Google Search" (tools: google_search).
 *
 * Env: GEMINI_API_KEY (aistudio.google.com → Get API key)
 *      GEMINI_MODEL (varsayılan gemini-2.5-flash)
 *      GEMINI_FALLBACK_MODEL (kota/limit hatasında denenecek, varsayılan gemini-2.5-flash-lite)
 */
const API = "https://generativelanguage.googleapis.com/v1beta/models";

export interface LlmCall {
  system: string;
  user: string;
  maxTokens: number;
  webSearch: boolean;
}

export interface LlmResult {
  text: string;
  searched: { title: string; url: string }[];
  usage: { input_tokens: number; output_tokens: number; web_searches: number; model: string };
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: { web?: { uri: string; title?: string } }[];
    };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
  error?: { code: number; message: string; status: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callModel(model: string, c: LlmCall): Promise<GeminiResponse & { httpStatus: number }> {
  const res = await fetch(`${API}/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: c.system }] },
      contents: [{ role: "user", parts: [{ text: c.user }] }],
      ...(c.webSearch ? { tools: [{ google_search: {} }] } : {}),
      generationConfig: { maxOutputTokens: Math.max(c.maxTokens, 8192), temperature: 0.7 },
    }),
  });
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  return { ...json, httpStatus: res.status };
}

export async function geminiGenerate(c: LlmCall): Promise<LlmResult> {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY tanımlı değil");
  const primary = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const fallback = process.env.GEMINI_FALLBACK_MODEL || "gemini-2.5-flash-lite";
  const models = primary === fallback ? [primary] : [primary, fallback];

  let last: (GeminiResponse & { httpStatus: number }) | null = null;
  let usedModel = primary;

  outer: for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      usedModel = model;
      last = await callModel(model, c);
      if (last.httpStatus === 200) break outer;
      // 429 = dakika/gün limiti; 503 = aşırı yük. Kısa bekleyip bir kez daha dene, sonra yedek modele geç.
      if (last.httpStatus === 429 || last.httpStatus === 503) {
        await sleep(attempt === 0 ? 8000 : 0);
        continue;
      }
      break outer; // başka hata: yedek modele geçmenin anlamı yok
    }
  }

  if (!last || last.httpStatus !== 200) {
    const msg = last?.error?.message ?? `HTTP ${last?.httpStatus}`;
    const hint =
      last?.httpStatus === 429
        ? " — Ücretsiz Gemini kotası doldu (dakikalık ya da günlük). Biraz bekleyin veya GEMINI_MODEL'i değiştirin."
        : "";
    throw new Error(`Gemini (${usedModel}) hatası: ${msg.slice(0, 400)}${hint}`);
  }

  const cand = last.candidates?.[0];
  if (!cand) throw new Error(`Gemini boş yanıt döndü${last.promptFeedback?.blockReason ? ` (${last.promptFeedback.blockReason})` : ""}`);
  if (cand.finishReason === "MAX_TOKENS") throw new Error("Gemini çıktı sınırına takıldı (maxTokens)");

  const text = (cand.content?.parts ?? []).filter((p) => !p.thought && p.text).map((p) => p.text).join("");
  const gm = cand.groundingMetadata;
  return {
    text,
    searched: (gm?.groundingChunks ?? [])
      .filter((g) => g.web?.uri)
      .map((g) => ({ title: g.web!.title ?? g.web!.uri, url: g.web!.uri })),
    usage: {
      input_tokens: last.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: (last.usageMetadata?.candidatesTokenCount ?? 0) + (last.usageMetadata?.thoughtsTokenCount ?? 0),
      web_searches: gm?.webSearchQueries?.length ?? 0,
      model: usedModel,
    },
  };
}
