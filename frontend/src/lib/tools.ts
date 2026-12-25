// The tools of Kraing and the features inside each one. The list is public/tools.json: the menu, the tools page, the page
// of each tool and the menu of the handwriting tool are all made from it. A new tool or feature is one entry there.
import LIST from "../../public/tools.json";
import type { IconName } from "@/components/icon-sprite";
import { getJson } from "./api";

export interface Feature {
  href: string; label: string; text: string; icon: IconName;
  /** the permission needed to use it; none = everybody who may use the tool */
  perm?: string;
  /** served by a program of its own (next.config.ts forwards it): opened with a full page load */
  external?: boolean;
}

export interface Tool {
  id: string; name: string; icon: IconName;
  /** Khmer name */
  km?: string;
  perm?: string;
  features: Feature[];
  /** one line about the work that waits, and numbers to show beside features (by href) */
  state?: () => Promise<{ text: string; counts?: Record<string, number> }>;
}

const n = (x: number, one: string) => `${x.toLocaleString("en-US")} ${one}${x === 1 ? "" : "s"}`;
const HW = "/handwriting";

const STATE: Record<string, Tool["state"]> = {
  speech: async () => {
    const { tasks } = await getJson<{ tasks: unknown[] }>("/api/tasks");
    return { text: tasks.length ? n(tasks.length, "task") : "No tasks yet", counts: { "/tasks": tasks.length } };
  },
  handwriting: async () => {
    const { counts: c } = await getJson<{ counts: Record<string, number> }>(`${HW}/api/images`);
    return { text: `${n(c.auto, "page")} to review`,
             counts: { [`${HW}?show=auto`]: c.auto, [`${HW}?show=reviewed`]: c.reviewed, [`${HW}?open=draft`]: c.todo + c.error } };
  },
};

export const TOOLS: Tool[] = (LIST as Tool[]).map(t => ({ ...t, state: STATE[t.id] }));

export const NOT_RUNNING = "This tool is not running. Start Kraing again with start.bat.";

/** The tools this user may open, each with only the features they may use. */
export const toolsFor = (can: (perm: string) => boolean): Tool[] =>
  TOOLS.filter(t => !t.perm || can(t.perm)).map(t => ({ ...t, features: t.features.filter(f => !f.perm || can(f.perm)) }));

/** The tool and the feature that a page of the app belongs to. */
export function whereIs(path: string, query = ""): { tool?: string; href?: string } {
  if (path.startsWith("/tools/")) return { tool: path.split("/")[2] };
  const full = path + (query ? "?" + query : "");
  for (const t of TOOLS) {
    const f = t.features.find(x => x.href === full) || t.features.find(x => x.href === path || path.startsWith(x.href + "/"));
    if (f) return { tool: t.id, href: f.href };
  }
  return {};
}
