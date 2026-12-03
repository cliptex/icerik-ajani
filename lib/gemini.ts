import "server-only";
import { searchConfigured, webSearch } from "./websearch";

/**
 * Google Gemini sağlayıcısı (ücretsiz katman).
 *
 * Web araması iki yoldan biriyle yapılır:
 *  - "tavily"  : Gemini'ye web_search fonksiyonu verilir, aramayı Tavily yapar (Gemini 3 ücretsiz katmanda çalışır)
 *  - "google"  : Gemini'nin kendi Google araması (grounding) — ücretsiz katmanda yalnızca bazı eski modellerde var
 * GEMINI_SEARCH=tavily|google; boşsa TAVILY_API_KEY varsa tavily, yoksa google.
 *
 * Env: GEMINI_API_KEY, GEMINI_MODEL (varsayılan gemini-3.5-flash), GEMINI_FALLBACK_MODEL (varsayılan gemini-3.1-flash-lite)
 */
const API = "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_SEARCHES = Number(process.env.WEB_SEARCH_MAX_USES || 8);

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

type Part = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
};
type Content = { role: "user" | "model"; parts: Part[] };

interface GeminiResponse {
  candidates?: {
    content?: Content;
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: { web?: { uri: string; title?: string } }[];
    };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
  error?: { code: number; message: string; status: string };
  httpStatus: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function searchMode(): "tavily" | "google" {
  const m = process.env.GEMINI_SEARCH;
  if (m === "tavily" || m === "google") return m;
  return searchConfigured() ? "tavily" : "google";
}

const SEARCH_TOOL = {
  functionDeclarations: [
    {
      name: "web_search",
      description:
        "İnternette güncel bilgi arar. Kısa, net sorgular kullan (Türkçe veya İngilizce). Sonuç: başlık, url, içerik özeti, tarih.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Arama sorgusu" } },
        required: ["query"],
      },
    },
  ],
};

async function generate(model: string, system: string, contents: Content[], tools: unknown[] | undefined, maxTokens: number) {
  // 429/503'te bir kez bekleyip tekrar dene
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        ...(tools ? { tools } : {}),
        generationConfig: { maxOutputTokens: Math.max(maxTokens, 8192), temperature: 0.7 },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as Omit<GeminiResponse, "httpStatus">;
    const out = { ...json, httpStatus: res.status };
    if ((res.status === 429 || res.status === 503) && attempt === 0) {
      await sleep(8000);
      continue;
    }
    return out;
  }
  throw new Error("unreachable");
}

function errText(r: GeminiResponse, model: string) {
  const msg = r.error?.message ?? `HTTP ${r.httpStatus}`;
  const hint =
    r.httpStatus === 429 ? " — Ücretsiz Gemini kotası doldu (dakikalık/günlük). Biraz bekleyin." : "";
  return `Gemini (${model}) hatası: ${msg.slice(0, 400)}${hint}`;
}

/** Tek model ile tam bir ajan çalıştırması (gerekirse arama döngüsü). */
async function runWithModel(model: string, c: LlmCall): Promise<LlmResult> {
  const mode = c.webSearch ? searchMode() : null;
  const contents: Content[] = [{ role: "user", parts: [{ text: c.user }] }];
  const searched: { title: string; url: string }[] = [];
  const usage = { input_tokens: 0, output_tokens: 0, web_searches: 0, model };

  const tools =
    mode === "tavily" ? [SEARCH_TOOL] : mode === "google" ? [{ google_search: {} }] : undefined;

  for (let turn = 0; turn <= MAX_SEARCHES + 1; turn++) {
    // Arama hakkı bittiyse aracı kaldırıp son cevabı iste
    const allowTools = mode !== "tavily" || usage.web_searches < MAX_SEARCHES;
    const r = await generate(model, c.system, contents, allowTools ? tools : undefined, c.maxTokens);
    if (r.httpStatus !== 200) {
      const e = new Error(errText(r, model)) as Error & { status?: number };
      e.status = r.httpStatus;
      throw e;
    }

    usage.input_tokens += r.usageMetadata?.promptTokenCount ?? 0;
    usage.output_tokens += (r.usageMetadata?.candidatesTokenCount ?? 0) + (r.usageMetadata?.thoughtsTokenCount ?? 0);

    const cand = r.candidates?.[0];
    if (!cand?.content) {
      throw new Error(`Gemini boş yanıt döndü${r.promptFeedback?.blockReason ? ` (${r.promptFeedback.blockReason})` : ""}`);
    }

    // Google grounding kaynakları
    const gm = cand.groundingMetadata;
    if (gm) {
      usage.web_searches += gm.webSearchQueries?.length ?? 0;
      for (const g of gm.groundingChunks ?? []) {
        if (g.web?.uri) searched.push({ title: g.web.title ?? g.web.uri, url: g.web.uri });
      }
    }

    const parts = cand.content.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);

    if (!calls.length) {
      if (cand.finishReason === "MAX_TOKENS") throw new Error("Gemini çıktı sınırına takıldı (maxTokens)");
      const text = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join("");
      return { text, searched, usage };
    }

    // Modelin cevabını (thoughtSignature dahil) aynen geçmişe ekle, sonra arama sonuçlarını ver
    contents.push({ role: "model", parts });
    const responses: Part[] = [];
    for (const p of calls) {
      const fc = p.functionCall!;
      const query = String(fc.args?.query ?? "").slice(0, 300);
      let response: Record<string, unknown>;
      if (usage.web_searches >= MAX_SEARCHES) {
        response = { error: "Arama hakkı doldu, elindeki bilgiyle cevabı yaz." };
      } else {
        usage.web_searches++;
        try {
          const hits = await webSearch(query);
          hits.forEach((h) => searched.push({ title: h.title, url: h.url }));
          response = { results: hits };
        } catch (e) {
          response = { error: (e as Error).message };
        }
      }
      responses.push({ functionResponse: { name: fc.name, response, ...(fc.id ? { id: fc.id } : {}) } });
    }
    contents.push({ role: "user", parts: responses });
  }
  throw new Error("Gemini arama döngüsü sonlanmadı");
}

export async function geminiGenerate(c: LlmCall): Promise<LlmResult> {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY tanımlı değil");
  const primary = process.env.GEMINI_MODEL || "gemini-3.5-flash";
  const fallback = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.1-flash-lite";

  try {
    return await runWithModel(primary, c);
  } catch (e) {
    const status = (e as { status?: number }).status;
    // Kota (429), aşırı yük (503) ya da model artık yok (400/404) → yedek modeli dene
    if (fallback && fallback !== primary && status && [400, 404, 429, 503].includes(status)) {
      try {
        return await runWithModel(fallback, c);
      } catch (e2) {
        throw new Error(`${(e as Error).message}\nYedek model de başarısız: ${(e2 as Error).message}`);
      }
    }
    throw e;
  }
}
