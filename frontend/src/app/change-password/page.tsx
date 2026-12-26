"use client";
// First sign-in: replace the first password from the administrator with your own. Until then the server refuses
// every other request, so every page behind the login sends you here.
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AuthLayout } from "@/components/AuthLayout";
import { PasswordRules } from "@/components/PasswordRules";
import { api, changePassword, getJson } from "@/lib/api";
import { isStrong, MAX_PASSWORD } from "@/lib/password";
import type { Me } from "@/lib/types";

export default function ChangePasswordPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getJson<{ user: Me | null }>("/api/auth/me")
      .then(j => !j.user ? router.replace("/login") : j.user.must_change ? (setMe(j.user), setName(j.user.username)) : router.replace("/tools"))
      .catch(() => router.replace("/login"));
  }, [router]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next !== f.again) return setErr("The two new passwords are not the same.");
    setErr(""); setBusy(true);
    try {
      await changePassword(me!.username, f.current, f.next, name);
      router.replace("/tools");
    } catch (x: any) { setErr(x.message); setBusy(false); }
  };

  const signOut = async () => { await api("/api/auth/logout").catch(() => {}); location.href = "/login"; };

  return (
    <AuthLayout>
    {me && <form className="auth-card" onSubmit={submit} noValidate>
      <h1>Choose your own password</h1>
      {me.role === "admin" && <label className="fld"><span>User name</span>
        <input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} value={name} onChange={e => setName(e.target.value.trim().toLowerCase())} /></label>}
      <label className="fld"><span>First password</span>
        <input type="password" autoComplete="current-password" autoFocus required value={f.current}
               onChange={e => setF({ ...f, current: e.target.value })} /></label>
      <label className="fld"><span>New password</span>
        <input type="password" autoComplete="new-password" required maxLength={MAX_PASSWORD} value={f.next}
               onChange={e => setF({ ...f, next: e.target.value })} /></label>
      <PasswordRules password={f.next} username={name} />
      <label className="fld"><span>New password again</span>
        <input type="password" autoComplete="new-password" required maxLength={MAX_PASSWORD} value={f.again}
               onChange={e => setF({ ...f, again: e.target.value })} /></label>
      <div className="errmsg" role="alert">{err}</div>
      <button type="submit" className="auth-submit" disabled={busy || !f.current || !name || !isStrong(f.next, name) || !f.again}>
        {busy ? "Saving…" : "Save and continue"}</button>
      <button type="button" className="link" onClick={signOut}>Sign out</button>
    </form>}
    </AuthLayout>
  );
}
