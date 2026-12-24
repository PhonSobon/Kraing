// The tools of Kraing. A new tool is one entry here: it then shows on the tools page, on the home page and in the menu.
import { getJson } from "./api";

export interface Tool {
  id: string;
  /** Khmer and English name */
  km: string; name: string;
  text: string;
  href: string; open: string;
  /** served by a program of its own (next.config.ts forwards it): opened with a full page load */
  external?: boolean;
  /** the permission needed to use it; none = everybody who is signed in */
  perm?: string;
  page: "black" | "white";
  /** one short line about the work that waits, or null */
  state: () => Promise<string | null>;
}

const n = (x: number, one: string, many = one + "s") => `${x.toLocaleString("en-US")} ${x === 1 ? one : many}`;

export const TOOLS: Tool[] = [
  {
    id: "speech", km: "សំឡេង", name: "Speech", page: "black", href: "/tasks", open: "Open speech",
    text: "Cut recordings into clips, let the speech model write a first text, then correct and review it.",
    state: async () => {
      const { tasks } = await getJson<{ tasks: unknown[] }>("/api/tasks");
      return tasks.length ? `${n(tasks.length, "task")} in your list` : "No tasks in your list yet";
    },
  },
  {
    id: "handwriting", km: "អក្សរដៃ", name: "Handwriting", page: "white", href: "/handwriting", open: "Open handwriting", external: true,
    perm: "handwriting.review",
    text: "Upload photos, PDF or ZIP files, let Claude read each line, then correct and review the text.",
    state: async () => {
      const { counts: c } = await getJson<{ counts: Record<string, number> }>("/handwriting/api/images");
      return `${n(c.auto + c.todo + c.error, "page")} to review, ${c.reviewed.toLocaleString("en-US")} reviewed`;
    },
  },
];
