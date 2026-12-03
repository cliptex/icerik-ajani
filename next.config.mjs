/** @type {import('next').NextConfig} */
const nextConfig = {
  // /prompts/*.md dosyaları API route'larında fs ile okunuyor; Vercel paketine dahil et
  experimental: {
    outputFileTracingIncludes: {
      "/api/**": ["./prompts/**/*.md"],
    },
  },
};

export default nextConfig;
