"use client";
// The home page, open to everybody. One long open ក្រាំង, the folded manuscript book, which comes in two kinds: white paper with
// dark ink (Handwriting) and black paper with yellow writing (Speech). Each shows the work itself: what goes in, and its text.
import Link from "next/link";
import { useEffect, useState } from "react";
import { BrandName, Logo } from "@/components/Logo";
import { ThemeSwitch } from "@/components/theme";
import { getJson } from "@/lib/api";
import type { Me } from "@/lib/types";

const WRITTEN = ["ខ្ញុំស្រឡាញ់", "អក្សរខ្មែរ"], SAID = "សួស្តី អ្នកទាំងអស់គ្នា";
/** Heights of the sound wave: a word, a short pause, then a longer phrase. */
const WAVE = Array.from({ length: 56 }, (_, i) => {
  const word = i < 15 ? Math.sin((i + .5) / 15 * Math.PI) : i < 21 ? 0 : Math.sin((i - 20.5) / 35 * Math.PI) ** .6;
  return 3 + word * (34 + 50 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * .63)));
});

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
        <div className="start-say">
          <h1 className="moul" lang="km"><span>ប្រែអក្សរដៃ និងសំឡេងខ្មែរ</span> <span>ទៅជាទិន្នន័យ</span></h1>
          <div>
            <p>Turn Khmer handwriting, speech and license plates into data. Only you see your files.</p>
            <Link className="start-go" href={me ? "/tools" : "/login"} style={me === undefined ? { visibility: "hidden" } : undefined}>{me ? "Open the tools" : "Sign in"}</Link>
          </div>
        </div>
        <nav className="book" aria-label="Tools">
          <Link className="book-white" href={to("/tools/handwriting")} aria-label="Handwriting">
            <span className="leaf"><span className="leaf-in book-hand" lang="km" aria-hidden="true">{WRITTEN[0]}<br />{WRITTEN[1]}</span><span className="leaf-name"><b lang="km">អក្សរដៃ</b> Handwriting</span></span>
            <span className="leaf"><span className="leaf-in book-text" lang="km" aria-hidden="true">{WRITTEN.join("")}</span></span>
          </Link>
          <Link className="book-black" href={to("/tools/speech")} aria-label="Speech">
            <span className="leaf"><span className="leaf-in" aria-hidden="true"><svg viewBox="0 0 336 100" className="book-wave">
              {WAVE.map((h, i) => <rect key={i} x={i * 6 + 1} y={50 - h / 2} width="3" height={h} rx="1.5" />)}</svg></span><span className="leaf-name"><b lang="km">សំឡេង</b> Speech</span></span>
            <span className="leaf"><span className="leaf-in book-text" lang="km" aria-hidden="true">{SAID}</span></span>
          </Link>
          <Link className="book-plate" href={to("/tools/plates")} aria-label="License plates">
            <span className="plate-drawn" aria-hidden="true"><span lang="km">ភ្នំពេញ</span><b>2A-8268</b><small>PHNOM PENH</small></span>
            <span><b lang="km">ស្លាកលេខ</b> License plates</span>
          </Link>
        </nav>
      </main>
    </div>
  );
}
