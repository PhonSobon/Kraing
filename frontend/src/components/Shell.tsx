"use client";
// Platform shell: top bar (brand, save status, account menu), left menu, breadcrumbs.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { api, changePassword } from "@/lib/api";
import { isStrong } from "@/lib/password";
import { roleInfo } from "@/lib/roles";
import { ConnectChip, ConnectWelcome, LATER } from "./Connect";
import { Icon } from "./Icon";
import { BrandName, Logo } from "./Logo";
import { PasswordRules } from "./PasswordRules";
import { useNotify } from "./notify";
import { useSession } from "./session";
import { syncNow } from "../../../local/sync.js";
import { SideMenu } from "./SideMenu";
import { SyncChip } from "./SyncChip";
import { ThemeSwitch } from "./theme";

export function Shell({ children }: { children: ReactNode }) {
  const { me, crumbs, save } = useSession();
  const path = usePathname();
  const [side, setSide] = useState<"" | "hidden" | "open">("");
  const [menu, setMenu] = useState(false);
  const [pw, setPw] = useState(false);

  useEffect(() => { document.body.classList.toggle("side-hidden", side === "hidden"); document.body.classList.toggle("side-open", side === "open"); }, [side]);
  useEffect(() => { setSide(s => s === "open" ? "" : s); }, [path]);
  useEffect(() => {                                            // phones: Esc closes the open menu
    if (side !== "open") return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setSide(""); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [side]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!(e.target as Element).closest(".me")) setMenu(false); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menu]);

  const logout = async () => {
    window.dispatchEvent(new Event("app:flush"));     // pages save what is still pending
    await new Promise(r => setTimeout(r, 300));
    await Promise.race([syncNow(), new Promise(r => setTimeout(r, 4000))]);      // the last changes go online first
    await api("/api/auth/logout").catch(() => {});
    sessionStorage.removeItem(LATER);
    location.href = "/login";
  };

  return (
    <>
      <div className="layout">
        {side === "open" && <div className="side-backdrop" aria-hidden="true" onClick={() => setSide("")} />}
        <nav className="sidebar" aria-label="Main menu">
          <Link className="brand" href="/" aria-label="Kraing home">
            <Logo />
            <BrandName />
          </Link>
          <Suspense><SideMenu /></Suspense>
          <div className="side-foot"><b>{me.name || me.username}</b>{me.role_label}</div>
        </nav>

        <div className="content">
          <header className="appbar">
            <button className="crumb-toggle" title="Show / hide menu" aria-label="Show / hide menu"
                    onClick={() => setSide(s => matchMedia("(max-width:800px)").matches ? (s === "open" ? "" : "open") : (s === "hidden" ? "" : "hidden"))}>
              <Icon name="menu" />
            </button>
            <div className="crumbs">
              {crumbs.map(([label, href], k) => (
                <Fragment key={k}>
                  {k > 0 && <span className="crumb-sep"><Icon name="chevron-right" /></span>}
                  {href ? <Link href={href}>{label}</Link> : <span>{label}</span>}
                </Fragment>
              ))}
            </div>
            <span style={{ flex: 1 }} />
            <span className={`save-state${save.kind === "err" ? " err" : ""}`}>
              {save.text && save.kind === "ok" && <Icon name="check" />}{save.text && save.kind === "err" && <Icon name="alert" />}{save.text}
            </span>
            <SyncChip />
            <ConnectChip />
            <ThemeSwitch className="bar-theme" />
            <div className="me">
              <button className="avatar" type="button" aria-haspopup="menu" aria-label="Your account" title={`${me.name} (${me.role_label})`}
                      onClick={() => setMenu(m => !m)}>{(me.name || me.username).trim()[0].toUpperCase()}</button>
              {menu && (
                <div className="me-menu" role="menu">
                  <div className="me-who"><b>{me.name}</b><span className="muted">{me.username}</span></div>
                  <div className={`me-role r-${me.role}`}><b><span className="role-mark" /> {me.role_label}</b>{roleInfo(me.role)?.summary}</div>
                  <button type="button" className="me-item" role="menuitem" onClick={() => { setMenu(false); setPw(true); }}>{me.role === "admin" ? "Change user name or password" : "Change password"}</button>
                  <div className="me-theme"><span>Theme</span><ThemeSwitch labels /></div>
                  <button type="button" className="me-item" role="menuitem" onClick={logout}>Sign out</button>
                </div>
              )}
            </div>
          </header>
          <main className="main">{children}</main>
        </div>
      </div>
      <ConnectWelcome />
      {pw && <PasswordDialog onClose={() => setPw(false)} />}
    </>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const { notify } = useNotify();
  const { me } = useSession();
  const ref = useRef<HTMLDialogElement>(null);
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [name, setName] = useState(me.username);
  const [err, setErr] = useState("");
  const renamed = name !== me.username;
  useEffect(() => { ref.current?.showModal(); }, []);
  const ok = async () => {
    if (f.next !== f.again) return setErr("The two new passwords are not the same.");
    try {
      await changePassword(me.username, f.current, f.next, name);
      if (renamed) return location.reload();
      notify("Password changed. Other browsers are signed out, and Claude Code must be connected again.", "success");
      onClose();
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <dialog className="confirm" ref={ref} onClose={onClose}>
      <h3>{me.role === "admin" ? "Change user name or password" : "Change password"}</h3>
      {me.role === "admin" && <label className="fld"><span>User name</span>
        <input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} value={name} onChange={e => setName(e.target.value.trim().toLowerCase())} /></label>}
      <label className="fld"><span>Current password</span>
        <input type="password" autoComplete="current-password" autoFocus value={f.current} onChange={e => setF({ ...f, current: e.target.value })} /></label>
      <label className="fld"><span>New password{me.role === "admin" && " (leave empty to keep it)"}</span>
        <input type="password" autoComplete="new-password" value={f.next}
               onChange={e => setF({ ...f, next: e.target.value })} /></label>
      {(f.next || me.role !== "admin") && <PasswordRules password={f.next} username={name} />}
      <label className="fld"><span>New password again</span>
        <input type="password" autoComplete="new-password" value={f.again}
               onChange={e => setF({ ...f, again: e.target.value })} /></label>
      <div className="errmsg">{err}</div>
      <div className="confirm-actions">
        <button type="button" className="sec" onClick={onClose}>Cancel</button>
        <button type="button" disabled={!f.current || !name || (f.next || !renamed ? !isStrong(f.next, name) || !f.again : false)} onClick={ok}>Change</button>
      </div>
    </dialog>
  );
}
