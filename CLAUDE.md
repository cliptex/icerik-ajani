# İçerik Ajanı — Claude Code rehberi

YouTube kanalları için konu araştırma → doğrulama → senaryo/shorts/SEO → risk → kendi sesiyle seslendirme → video hattı.
Arayüz dili Türkçe; kod yorumları Türkçe, tanımlayıcılar İngilizce.

## Yığın
- Next.js 16 (App Router, `proxy.ts` = panel basic auth), React 19, TypeScript, Zod 4 — Vercel (fra1)
- Supabase Postgres + Storage (`media` bucket, private). Sunucu yalnızca service role ile bağlanır; RLS açık, politika yok.
- Yapay zekâ: `lib/agent.ts` sağlayıcı zinciri (Anthropic → Gemini → Groq), web araması Tavily (`lib/websearch.ts`)
- Worker: Kaggle (2 CPU işçisi, `lib/kaggle.ts`) → `worker/render.mjs` (ffmpeg) + `worker/tts.py` (Chatterbox, kendi ses klonu)
- Arayüz: mobil öncelikli; `/` ana sayfa (hoş geldin bildirimi, animasyonlu ofis `components/Office.tsx`), `/konular`, `/scripts/[id]` yükleme paketi, `/settings`. İkonlar `components/Icons.tsx`, emoji kullanma.
- Yayın akışı: kullanıcı videoyu indirip elle yükler; `lib/cleanup.ts` (Yüklendi → dosyalar silinir, 2 gün işaretsiz hazır konu silinir), hatırlatma `lib/push.ts`
- Otomatik pilot: `lib/autopilot.ts` — her çağrıda TEK adım, `autopilot_state` kilidiyle

## Kurallar
- Ajan promptları `prompts/<ajan>.md`; kanal ayarı `{{channel.block}}` ile DB'den gelir. Prompta iç ayar sızdırma.
- Ajan adımları yalnızca `lib/steps.ts` içinde; route'lar ince sarmalayıcı.
- Kritik DB yazmalarında `must()` kullan (sessiz hata olmasın). Bilinçli best-effort yazmalar yorumla işaretli.
- Vercel fonksiyonları 300 sn sınırında: uzun iş = otomatik pilotta ayrı adım ya da worker işi.
- Gizli anahtar asla repoya girmez (Vercel env + GitHub secrets). Yeni env değişkeni → `.env.example` + Ayarlar kontrol listesi (`components/Setup.tsx`).
- Şema değişikliği: `supabase/migrations/000N_*.sql` dosyası + Supabase'e aynı migration.

## Komutlar
```bash
npx tsc --noEmit          # tip kontrolü
npx next build            # derleme (SUPABASE_URL/KEY sahte değerle de derlenir)
node --check worker/render.mjs
```

## Kurulu yardımcılar (.claude/) — kaynak: affaan-m/everything-claude-code (MIT, bkz. .claude/ECC-LICENSE)
- Ajanlar: `code-reviewer`, `typescript-reviewer`, `security-reviewer`, `database-reviewer` (Supabase), `silent-failure-hunter`, `build-error-resolver`
- Komutlar: `/code-review`, `/build-fix`
- Skill'ler: nextjs-turbopack, postgres-patterns, database-migrations, security-review, error-handling, cost-aware-llm-pipeline, verification-loop, seo, short-video-distribution
- Kurallar: `.claude/rules/` (TypeScript stil + güvenlik)
- Değişiklik sonrası: `security-reviewer` + `silent-failure-hunter` ile gözden geçir; şema değişikliğinde `database-reviewer`.
