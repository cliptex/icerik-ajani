import "server-only";

/**
 * Sağlayıcıdan bağımsız web araması (Tavily). Ücretsiz plan: 1.000 kredi/ay, kart gerekmez.
 * Env: TAVILY_API_KEY (app.tavily.com)
 */
export interface SearchHit {
  title: string;
  url: string;
  content: string;
  published_date?: string;
}

export function searchConfigured() {
  return Boolean(process.env.TAVILY_API_KEY);
}

export async function webSearch(query: string, maxResults = 5): Promise<SearchHit[]> {
  const key = process.env.TAVILY_API_KEY;
  if (!key) throw new Error("TAVILY_API_KEY tanımlı değil (app.tavily.com → ücretsiz anahtar)");
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query,
      search_depth: "basic", // 1 kredi
      max_results: maxResults,
      include_answer: false,
    }),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { results?: SearchHit[] };
  return (json.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    content: (r.content ?? "").slice(0, 1200),
    published_date: r.published_date,
  }));
}
