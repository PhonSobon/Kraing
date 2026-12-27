"use client";
// The logged-in user (GET /api/auth/me) and what the role may do, the breadcrumbs and the header's save status.
// Wraps every page behind the login: nobody signed in -> /login; still on the first password -> /change-password.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getJson } from "@/lib/api";
import { useAccount } from "../../../local/db.js";
import { startRelay } from "../../../local/relay.js";
import { startSync } from "../../../local/sync.js";
import type { Me } from "@/lib/types";

export { ROLE_LABEL } from "@/lib/roles";

export type Crumb = [label: string, href?: string];
export type SaveKind = "ok" | "err" | "";

interface SessionApi {
  me: Me;
  can: (perm: string) => boolean;
  crumbs: Crumb[];
  setCrumbs: (c: Crumb[]) => void;
  save: { text: string; kind: SaveKind };
  setSave: (text: string, kind?: SaveKind) => void;
}

const Ctx = createContext<SessionApi | null>(null);
export const useSession = () => useContext(Ctx)!;

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [save, setSaveState] = useState<{ text: string; kind: SaveKind }>({ text: "", kind: "" });

  useEffect(() => {
    // the work is in this browser and the same in the person's other browsers; the relay lets the person's own Claude Code reach it while a page is open
    const open = async (me: Me) => { await useAccount(me.home).then(startSync).catch(() => {}); startRelay(); setMe(me); };
    getJson<{ user: Me | null }>("/api/auth/me")
      .then(j => !j.user ? router.replace("/login") : j.user.must_change ? router.replace("/change-password") : open(j.user))
      .catch(() => router.replace("/login"));
  }, [router]);

  const can = useCallback((perm: string) => !!me?.permissions.includes(perm), [me]);
  const setSave = useCallback((text: string, kind: SaveKind = "") => setSaveState({ text, kind }), []);
  if (!me) return <div className="boot muted">Loading…</div>;
  return (
    <Ctx.Provider value={{ me, can, crumbs, setCrumbs, save, setSave }}>
      {children}
    </Ctx.Provider>
  );
}

/** Set the breadcrumbs of a page. */
export function useCrumbs(crumbs: Crumb[]) {
  const { setCrumbs } = useSession();
  const key = JSON.stringify(crumbs);
  useEffect(() => { setCrumbs(JSON.parse(key)); }, [key, setCrumbs]);
}
