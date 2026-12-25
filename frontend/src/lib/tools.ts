// The tools of Kraing and the features inside each one. The list is public/tools.json: the menu, the tools page, the page
// of each tool and the menu of the handwriting tool are all made from it. A new tool or feature is one entry there.
import LIST from "../../public/tools.json";
import type { IconName } from "@/components/icon-sprite";
import { getJson } from "./api";
import { count } from "./format";
import type { TaskSummary } from "./types";

export interface Feature {
  href: string; label: string; text: string; icon: IconName;
  /** the permission needed to use it; none = everybody who may use the tool */
  perm?: string;
  /** served by a program of its own (next.config.ts forwards it): opened with a full page load */
  external?: boolean;
}

/** work that waits for this person: a link straight to it */
export interface Next { href: string; name: string; text: string }

export interface Tool {
  id: string; name: string; icon: IconName;
  /** Khmer name */
  km?: string;
  perm?: string;
  features: Feature[];
  /** one line about the work that waits, and numbers to show beside features (by href) */
  state?: (role: string) => Promise<{ text: string; counts?: Record<string, number>; next?: Next[] }>;
}


const HW = "/handwriting";

const STATE: Record<string, Tool["state"]> = {
  speech: async role => {
    const { tasks } = await getJson<{ tasks: TaskSummary[] }>("/api/tasks");
    const all = { counts: { "/tasks": tasks.length }, text: tasks.length ? count(tasks.length, "task") : "No tasks yet" };
    if (role !== "annotator" && role !== "inspector") return all;
    const waits = (t: TaskSummary) => role === "inspector" ? t.stages.inspecting : t.stages.annotating + t.stages.returned;
    const what = role === "inspector" ? "to review" : "to annotate";
    const mine = tasks.filter(t => !t.can_claim && waits(t) > 0), sum = mine.reduce((a, t) => a + waits(t), 0);
    const next = mine.slice(0, 3).map(t => ({ href: `/tasks/${t.id}`, name: t.name,
      text: `${count(waits(t), "package")} ${what}` + (role === "annotator" && t.stages.returned ? `, ${t.stages.returned} returned to you` : "") }));
    const pull = tasks.filter(t => t.can_claim).length;
    return { ...all, next, text: sum ? `${count(sum, "package")} ${what}` : pull ? `${count(pull, "task")} to pull` : tasks.length ? "Nothing waits for you" : all.text };
  },
  handwriting: async () => {
    const { counts: c } = await getJson<{ counts: Record<string, number> }>(`${HW}/api/images`);
    return { text: `${count(c.auto, "page")} to review`,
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
