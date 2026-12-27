// The roles as the pages show them. The server has the same list (worker/index.js).
import type { Role } from "./types";

export interface RoleInfo { id: Role; label: string; summary: string }
export const ROLES: RoleInfo[] = [
  { id: "admin", label: "Administrator", summary: "Adds the accounts and sees the activity of everybody." },
  { id: "manager", label: "Project Manager", summary: "Prepares the pages and recordings, gives packages to the others, exports and pushes the datasets." },
  { id: "annotator", label: "Annotator", summary: "Gets packages, writes the text and sends them back." },
  { id: "inspector", label: "Reviewer", summary: "Gets packages, corrects the text and marks the pages as reviewed." },
];
export const ROLE_LABEL: Record<string, string> = Object.fromEntries(ROLES.map(r => [r.id, r.label]));
export const roleInfo = (id: string) => ROLES.find(r => r.id === id);
