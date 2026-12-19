import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "İçerik Ajanı Paneli", manifest: "/manifest.webmanifest", icons: { icon: "/icon.svg", apple: "/icon.svg" } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr">
      <body>
        <nav className="top">
          <a className="brand" href="/">İçerik Ajanı</a>
          <a href="/">Konular</a>
          <a href="/settings">Ayarlar</a>
        </nav>
        {children}
      </body>
    </html>
  );
}
