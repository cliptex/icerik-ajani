/** @type {import('next').NextConfig} */
const nextConfig = {
  // /prompts/*.md dosyaları API route'larında fs ile okunuyor; Vercel paketine dahil et
  // Modal SDK gRPC kullanıyor: paketlemeden Node'dan yüklensin
  serverExternalPackages: ["modal"],
  outputFileTracingIncludes: {
    "/api/**": ["./prompts/**/*.md"],
  },
};

export default nextConfig;
