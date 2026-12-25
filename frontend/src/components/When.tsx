import { fmtWhen } from "@/lib/format";

/** A date in short words; the exact time is in the tooltip. */
export function When({ at, none = "–" }: { at?: string | null; none?: string }) {
  return at ? <time className="when" dateTime={at.replace(" ", "T")} title={at}>{fmtWhen(at)}</time> : <span className="muted">{none}</span>;
}
