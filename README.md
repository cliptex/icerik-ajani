# İçerik Ajanı Paneli

Next.js 14 (App Router) + Supabase + Claude (web_search) + GitHub Actions (ffmpeg render) + YouTube Data API.

```
Günlük cron / "Konu araştır"  →  research ajanı → topics (pending)
Onayla / Reddet               →  approved / rejected
Doğrula                       →  verify ajanı → claims → verified
Senaryo yaz                   →  script ajanı → scripts → scripted
── Çalışma alanı (/scripts/[id]) ──
1 Görsel plan                 →  visuals ajanı (Pexels arama terimleri, ekran yazıları)
2 Ses kaydı                   →  tarayıcıdan bölüm bölüm SENİN SESİN (eksikler için ops. ElevenLabs klon)
3 SEO                         →  seo ajanı (başlıklar, açıklama, etiketler, bölümler, kapak yazısı)
4 Shorts                      →  shorts ajanı → kayıt → dikey video
5 Risk                        →  risk ajanı (reklam uygunluğu, iftira, telif, doğruluk) — "high" yayını engeller
6 Video oluştur               →  render_jobs → GitHub Actions worker (ffmpeg) → mp4 + kapak
   Yayın kuyruğu              →  manuel yükleme (kopyala/indir) ya da audit sonrası otomatik YouTube yükleme
```

## Altyapı

| Parça | Nerede |
|---|---|
| Veritabanı + dosyalar | Supabase `icerik-ajani` (eu-central-1), bucket `media` (private) |
| Panel + ajan API'leri | Vercel (repo'ya push → otomatik deploy) |
| Günlük araştırma | Vercel Cron `/api/cron/daily` (07:47 TR) |
| Video render + YouTube yükleme | `.github/workflows/worker.yml` (30 dk'da bir veya panelden anında) |
| Promptlar | `prompts/<ajan>.md` — kanal ayarları DB'den `{{channel.*}}` ile gelir |

## Ortam değişkenleri
Tam liste ve açıklamalar: `.env.example`.

## Bilinen sınırlar
- **Supabase Free dosya limiti 50 MB.** Worker bitrate'i buna göre ayarlar (`MAX_UPLOAD_MB=48`); uzun videolar 720p'ye düşebilir. Pro'ya geçince `MAX_UPLOAD_MB` değişkenini yükseltin.
- **YouTube API denetimi:** Denetlenmemiş Google projelerinden yüklenen videolar kalıcı olarak "özel" kilitlenir. Denetim onaylanana kadar `YOUTUBE_UPLOAD_ENABLED=false` kalsın; panel videoyu indirip başlık/açıklama/etiketleri kopyalamanı sağlar.
- **Kota:** Günlük 10.000 birim, video yükleme 1.600 birim → günde ~6 yükleme.
- **Altyazı zamanlaması** kelime sayısına göre orantılı dağıtılır (forced alignment yok); kısa bölümlerde iyi, uzun bölümlerde hafif kayabilir.
- **Para kazanma:** YouTube "inauthentic content" politikası şablon/seri üretim içeriği reklamdan çıkarır. Kendi sesin, kendi yorumun ve konu onayı bu yüzden zorunlu adımlar.

## Geliştirme

```bash
npm install && cp .env.example .env.local && npm run dev
# worker'ı yerelde denemek: (cd worker && npm i) && node worker/render.mjs
```

Migration'lar: `supabase/migrations/`.
