"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "./api";
import { IconHome, IconList, IconLogo, IconSettings } from "./Icons";

const ITEMS = [
  { href: "/", label: "Ana sayfa", Icon: IconHome },
  { href: "/konular", label: "Konular", Icon: IconList },
  { href: "/settings", label: "Ayarlar", Icon: IconSettings },
];

function Brand() {
  return (
    <Link href="/" className="brand">
      <span className="brand-mark"><IconLogo /></span>
      İçerik Ajanı
    </Link>
  );
}

/** Mobilde üst bar + alt sekme çubuğu; geniş ekranda yan menü. */
export default function Nav() {
  const path = usePathname();
  const [ready, setReady] = useState(0);

  useEffect(() => {
    api<{ counts: Record<string, number> }>("/api/topics?channel_id=all&status=ready")
      .then((r) => setReady(r.counts.ready ?? 0))
      .catch(() => {});
  }, [path]);

  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href) || (href === "/konular" && path.startsWith("/scripts")));

  return (
    <>
      <header className="topbar">
        <Brand />
        <div className="spacer" />
        {ready > 0 && <Link href="/konular" className="pill accent">{ready} hazır video</Link>}
      </header>
      <nav className="tabbar" aria-label="Ana menü">
        <div className="side-brand"><Brand /></div>
        {ITEMS.map(({ href, label, Icon }) => (
          <Link key={href} href={href} className={on(href) ? "on" : ""} aria-current={on(href) ? "page" : undefined}>
            <Icon />
            <span>{label}</span>
            {href === "/konular" && ready > 0 && <span className="badge-dot">{ready}</span>}
          </Link>
        ))}
        <div className="side-foot xs muted">Enes · YouTube içerik hattı</div>
      </nav>
    </>
  );
}
