"use client";
// An AI app (Claude Code, ChatGPT) sent the person here: allow it to use Kraing, or not. See backend/api/auth/connect.py.
import { useEffect, useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { api, getJson } from "@/lib/api";
import type { Me } from "@/lib/types";

export default function AllowPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [app, setApp] = useState<{ app: string; local: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const { user } = await getJson<{ user: Me | null }>("/api/auth/me");
        if (!user) return location.replace("/login?next=" + encodeURIComponent("/allow" + location.search));
        if (user.must_change) return location.replace("/change-password");
        const r = await fetch("/api/connect/request" + location.search), j = await r.json();
        if (!r.ok) throw new Error(j.error_description || j.error);
        setMe(user); setApp(j);
      } catch (e: any) { setErr(e.message || "Kraing is not answering."); }
    })();
  }, []);

  const answer = async (allow: boolean) => {
    setBusy(true); setErr("");
    try {
      const { to } = await api<{ to: string }>("/api/connect/allow", { ...Object.fromEntries(new URLSearchParams(location.search)), allow });
      location.href = to;
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  return (
    <AuthLayout>
      {(app || err) && <div className="auth-card">
        {app && me && <>
          <h1>Connect {app.app}?</h1>
          <p>It can open handwriting pages and save drafts as <b>{me.username}</b>. {app.local && "It runs on this computer. "}Only allow it if you started this yourself.</p>
        </>}
        <div className="errmsg" role="alert">{err}</div>
        {app && <>
          <button type="button" className="auth-submit" disabled={busy} onClick={() => answer(true)}>Allow</button>
          <button type="button" className="sec" disabled={busy} onClick={() => answer(false)}>Cancel</button>
        </>}
      </div>}
    </AuthLayout>
  );
}
