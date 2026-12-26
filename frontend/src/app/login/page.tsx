"use client";
// Sign in. There is no sign-up: the administrator adds every account with a first
// password, which its owner replaces on /change-password at the first sign-in.
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthLayout } from "@/components/AuthLayout";
import { Icon } from "@/components/Icon";
import { api, getJson, passwordKey } from "@/lib/api";
import type { Me } from "@/lib/types";

// after the sign-in: to the page where an AI app asks to connect or to the chosen tool, and to no other address
const next = (u: Me) => {
  const to = new URLSearchParams(location.search).get("next") || "";
  return u.must_change ? "/change-password" : to.startsWith("/allow?") || /^\/tools\/\w+$/.test(to) ? to : "/tools";
};

export default function LoginPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [f, setF] = useState({ username: "", password: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false), [show, setShow] = useState(false);

  useEffect(() => {
    getJson<{ user: Me | null }>("/api/auth/me")
      .then(j => j.user ? router.replace(next(j.user)) : setReady(true))
      .catch(() => { setReady(true); setErr("Kraing is not answering. Check your internet connection."); });
  }, [router]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const j = await api<{ user: Me }>("/api/auth/login", { username: f.username.trim(), key: await passwordKey(f.username.trim(), f.password) });
      router.replace(next(j.user));
    } catch (x: any) { setErr(x.message); setBusy(false); }
  };

  return (
    <AuthLayout>
      {ready && <form className="auth-card" id="loginForm" onSubmit={submit} noValidate>
        <label className="fld"><span>User name</span>
          <input id="lgUser" autoComplete="username" autoCapitalize="none" required autoFocus value={f.username}
                 onChange={e => setF({ ...f, username: e.target.value })} /></label>
        <label className="fld"><span>Password</span>
          <input id="lgPass" type={show ? "text" : "password"} autoCapitalize="none" spellCheck={false} autoComplete="current-password" required value={f.password}
                 onChange={e => setF({ ...f, password: e.target.value })} /></label>
        <label className="auth-show"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show password</label>
        <div className="errmsg" role="alert">{err}</div>
        <button type="submit" id="lgOk" className="auth-submit" disabled={busy || !f.username || !f.password}>
          {busy ? <><Icon name="loader" className="spin" /> Signing in…</> : "Sign in"}</button>
      </form>}
    </AuthLayout>
  );
}
