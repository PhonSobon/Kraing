export type Role = "admin" | "manager" | "annotator" | "inspector";   // inspector = the reviewer

export interface Me {
  username: string; home: string; name: string; role: Role; role_label: string; active: boolean; permissions: string[]; created: string;
  /** still the first password from the administrator: must choose their own */
  must_change: boolean; last_login?: string | null; last_seen?: string | null;
}
/** A clip of a recording. `before`: the person's text when Claude corrected it; null = the person decided about it. */
export interface Seg { id: number; start: number; end: number; text: string; deleted: boolean; before?: string | null }
