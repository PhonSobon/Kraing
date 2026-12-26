// The roles as the pages show them. The server has the same list (worker/index.js).
import type { Role } from "./types";

export interface RoleInfo { id: Role; label: string; summary: string }
export const ROLES: RoleInfo[] = [
  { id: "admin", label: "Administrator", summary: "Adds the accounts and sees the activity of everybody." },
  { id: "manager", label: "Project Manager", summary: "Prepares the pages and recordings, exports and pushes the datasets." },
  { id: "annotator", label: "Annotator", summary: "Writes the text, then saves a work file for the reviewer." },
  { id: "inspector", label: "Reviewer", summary: "Opens a work file, corrects it and marks it as reviewed." },
];
export const ROLE_LABEL: Record<string, string> = Object.fromEntries(ROLES.map(r => [r.id, r.label]));
export const roleInfo = (id: string) => ROLES.find(r => r.id === id);
