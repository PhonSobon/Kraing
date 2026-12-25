// The tools of Kraing and the features inside each one. The menu, the tools page and the page of each tool are all made
// from this list: a new tool or feature is one entry here.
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

export const TOOLS: Tool[] = [
  {
    id: "speech", km: "សំឡេង", name: "Speech", icon: "mic",
    features: [
      { href: "/upload", label: "Upload and cut audio", text: "Add long recordings and cut them into short clips.", icon: "scissors", perm: "audio.upload" },
      { href: "/upload?from=hub", label: "Load from Hugging Face", text: "Bring in a dataset that already has its text.", icon: "download", perm: "audio.upload" },
      { href: "/upload?from=folder", label: "Load from a folder", text: "Bring in audio files with their labels.", icon: "database", perm: "audio.upload" },
      { href: "/tasks", label: "Tasks", text: "Write the text with the speech model, correct it, review it and export it.", icon: "list-checks" },
      { href: "/duplicates", label: "Duplicates", text: "Find audio that was added twice.", icon: "copy", perm: "task.manage" },
      { href: "/dashboard", label: "Progress", text: "See how much is done and who did it.", icon: "chart", perm: "task.manage" },
    ],
    state: async () => {
      const { tasks } = await getJson<{ tasks: unknown[] }>("/api/tasks");
      return { text: tasks.length ? n(tasks.length, "task") : "No tasks yet", counts: { "/tasks": tasks.length } };
    },
  },
  {
    id: "handwriting", km: "អក្សរដៃ", name: "Handwriting", icon: "file", perm: "handwriting.review",
    features: [
      { href: `${HW}?show=auto`, label: "Review pages", text: "Correct the lines and text that Claude wrote.", icon: "check-circle", external: true },
      { href: `${HW}?show=reviewed`, label: "Reviewed pages", text: "Look again at the pages that are done.", icon: "list-checks", external: true },
      { href: `${HW}?open=upload`, label: "Upload pages", text: "Add photos, PDF or ZIP files.", icon: "upload", perm: "handwriting.manage", external: true },
      { href: `${HW}?open=draft`, label: "Run draft pages", text: "Let Claude read the pages that are not started.", icon: "recognize", perm: "handwriting.manage", external: true },
      { href: `${HW}?open=moved`, label: "Moved-out pages", text: "See math and other pages that were taken out, and bring them back.", icon: "inbox", perm: "handwriting.manage", external: true },
      { href: `${HW}?open=export`, label: "Export", text: "Save line images and text on this computer.", icon: "download", perm: "handwriting.manage", external: true },
      { href: `${HW}?open=push`, label: "Push to Hugging Face", text: "Send the reviewed lines to your dataset.", icon: "database", perm: "handwriting.manage", external: true },
    ],
    state: async () => {
      const { counts: c } = await getJson<{ counts: Record<string, number> }>(`${HW}/api/images`);
      return { text: `${n(c.auto, "page")} to review`,
               counts: { [`${HW}?show=auto`]: c.auto, [`${HW}?show=reviewed`]: c.reviewed, [`${HW}?open=draft`]: c.todo + c.error } };
    },
  },
  {
    id: "admin", name: "Administration", icon: "settings", perm: "users.manage",
    features: [
      { href: "/users", label: "Users and roles", text: "Add people and choose what they may do.", icon: "users" },
      { href: "/activity", label: "Activity", text: "See who worked today and what was changed.", icon: "activity" },
    ],
  },
];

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
