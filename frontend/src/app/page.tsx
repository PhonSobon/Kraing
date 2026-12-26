"use client";
// The home page, open to everybody: what Kraing is, and the two tools drawn as the folds of a ក្រាំង, the folded manuscript book.
import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { BrandName, Logo } from "@/components/Logo";
import { ThemeSwitch } from "@/components/theme";
import { getJson } from "@/lib/api";
import { TOOLS } from "@/lib/tools";
import type { Me } from "@/lib/types";

export default function Home() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);      // undefined: not known yet
  useEffect(() => { getJson<{ user: Me | null }>("/api/auth/me").then(j => setMe(j.user), () => setMe(null)); }, []);
  const to = (path: string) => me ? path : `/login?next=${encodeURIComponent(path)}`;
  return (
    <div className="start">
      <header>
        <Link className="start-brand" href="/" aria-label="Kraing home"><Logo /><BrandName /></Link>
        <ThemeSwitch />
      </header>
      <main>
        <h1 lang="km">ប្រែអក្សរដៃ និងសំឡេងខ្មែរ ទៅជាទិន្នន័យ</h1>
        <p>Turn Khmer handwriting and speech into data. Your files stay in your browser.</p>
        <Link className="start-go" href={me ? "/tools" : "/login"} style={me === undefined ? { visibility: "hidden" } : undefined}>{me ? "Open the tools" : "Sign in"}</Link>
        <nav className="folds" aria-label="Tools">
          {TOOLS.filter(t => t.km).map(t => (
            <Link key={t.id} href={to(`/tools/${t.id}`)}>
              <Icon name={t.icon} />
              <b className="moul" lang="km">{t.km}</b>
              <span>{t.name}</span>
            </Link>
          ))}
        </nav>
      </main>
    </div>
  );
}
