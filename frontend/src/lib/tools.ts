// The tools of Kraing and the features inside each one. The list is public/tools.json: the menu, the tools page, the page
// of each tool and the menu of the handwriting page are all made from it. A new tool or feature is one entry there.
import LIST from "../../public/tools.json";
import type { IconName } from "@/components/icon-sprite";
import * as pages from "../../../local/pages.js";
import * as packages from "../../../local/packages.js";
import * as plates from "../../../local/plates.js";
import * as speech from "../../../local/speech.js";
import { count } from "./format";

export interface Feature {
  href: string; label: string; text: string; icon: IconName;
  /** a page of its own outside Next.js: opened with a full page load */
  external?: boolean;
}
export interface Tool {
  id: string; name: string; icon: IconName; features: Feature[];
  /** Khmer name */
  km?: string;
  /** the permission needed; none = everybody */
  perm?: string;
  /** one line about the work in this browser, and numbers to show beside features (by href) */
  state?: () => Promise<{ text: string; counts?: Record<string, number> }>;
}

/** Packages that wait for this person: new ones, and finished ones that came back. */
export const waiting = async (kind?: string): Promise<{ kind: string }[]> => (await packages.load()).packages.filter((p: { kind: string; mine: boolean; sent: boolean; state: string; expired: boolean }) =>
  !p.expired && (!kind || p.kind === kind) && ((p.mine && p.state === "waiting") || (p.sent && p.state === "returned")));

const HW = "/handwriting";
const STATE: Record<string, Tool["state"]> = {
  speech: async () => {
    const list = await speech.list();
    return { text: list.length ? count(list.length, "recording") : "No recordings yet", counts: { "/speech": list.length, "/packages?tool=speech": (await waiting("speech").catch(() => [])).length } };
  },
  plates: async () => {
    const list = await plates.list(), of = (s: string) => list.filter((p: { status: string }) => p.status === s).length;
    return { text: !list.length ? "No photos yet" : of("auto") ? `${count(of("auto"), "photo")} to review` : count(list.length, "photo"),
             counts: { "/plates": list.length, "/plates?open=claude": of("todo"), "/plates?show=auto": of("auto"), "/plates?show=red": list.filter((p: any) => p.status === "auto" && p.plates.some((x: any) => !x.number.trim())).length, "/plates?show=reviewed": of("reviewed") } };
  },
  handwriting: async () => {
    const list = await pages.summary(), of = (s: string) => list.filter((p: { status: string }) => p.status === s).length;
    return { text: list.length ? `${count(of("auto"), "page")} to review` : "No pages yet",
             counts: { [`${HW}?show=auto`]: of("auto"), [`${HW}?show=reviewed`]: of("reviewed"), [`${HW}?open=draft`]: of("todo"), "/packages?tool=handwriting": (await waiting("handwriting").catch(() => [])).length } };
  },
};
export const TOOLS: Tool[] = (LIST as Tool[]).map(t => ({ ...t, state: STATE[t.id] }));
export const toolsFor = (can: (perm: string) => boolean): Tool[] => TOOLS.filter(t => !t.perm || can(t.perm));

/** The tool and the feature that a page of the app belongs to. */
export function whereIs(path: string, query = ""): { tool?: string; href?: string } {
  if (path.startsWith("/tools/")) return { tool: path.split("/")[2] };
  const full = path + (query ? "?" + query : "");
  for (const t of TOOLS) {
    const f = t.features.find(x => x.href === full) || t.features.find(x => x.href === path);
    if (f) return { tool: t.id, href: f.href };
  }
  return {};
}
