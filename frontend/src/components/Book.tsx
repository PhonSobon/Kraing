// The tools as an unfolded kraing: a manuscript book of one long folded sheet. Some were black and written in yellow,
// others white and written in ink, so the folds alternate. Each fold shows a sample of the work done there.
import Link from "next/link";
import type { ReactNode } from "react";
import type { Tool } from "@/lib/tools";

// a made-up phrase as sound: loudness of 60 slices, three words with pauses between them
const WAVE = Array.from({ length: 60 }, (_, i) => {
  const word = Math.max(0, Math.sin(((i % 21) / 18) * Math.PI));
  return i % 21 > 17 ? 1 : 3 + 30 * word * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.9)));
});

export function SpeechSample() {
  return (
    <svg className="sample" viewBox="0 0 420 130" aria-hidden="true">
      {WAVE.map((h, i) => <rect key={i} x={i * 7} y={42 - h} width="3.500" height={h * 2} rx="1.700" />)}
      {["ស្តាប់", "រួច", "សរសេរ"].map((w, i) => (
        <g key={w}>
          <path d={`M${i * 147} 88v8h122v-8`} />
          <text x={i * 147 + 61} y="122" textAnchor="middle">{w}</text>
        </g>
      ))}
    </svg>
  );
}

export function HandwritingSample() {
  return (
    <svg className="sample" viewBox="0 0 420 130" aria-hidden="true">
      {[42, 84, 126].map(y => <path key={y} className="rule" d={`M0 ${y}h420`} />)}
      <text className="hand" x="34" y="38">អក្សរខ្មែរនៅក្នុងដៃ</text>
      <text className="hand" x="34" y="80">សរសេរដោយមនុស្ស</text>
      <text className="hand" x="34" y="122">អានដោយម៉ាស៊ីន</text>
      <path className="box" d="M28 5h244v40H28z" /><path className="tab" d="M8 5h20v18H8z" /><text className="no" x="18" y="19" textAnchor="middle">1</text>
    </svg>
  );
}

const SAMPLE: Record<string, () => ReactNode> = { speech: SpeechSample, handwriting: HandwritingSample };

export function Book({ tools, state, quiet = false }: {
  tools: Tool[]; state?: Record<string, { text: string; bad?: boolean }>;
  /** only shows the tools, without links (home page) */
  quiet?: boolean;
}) {
  return (
    <ul className="book">
      {tools.map(t => {
        const Sample = SAMPLE[t.id], s = state?.[t.id];
        return (
          <li key={t.id} className={`fold ${t.page}`} data-tool={t.id}>
            {Sample && <Sample />}
            <h3><span className="moul" lang="km">{t.km}</span> <span className="en">{t.name}</span></h3>
            <p>{t.text}</p>
            {!quiet && <>
              <p className={`fold-state${s?.bad ? " bad" : ""}`} role="status">{s?.text ?? "Checking…"}</p>
              {t.external ? <a className="fold-open" href={t.href}>{t.open}</a> : <Link className="fold-open" href={t.href}>{t.open}</Link>}
            </>}
          </li>
        );
      })}
    </ul>
  );
}
