"use client";
// Users and roles (Administrator only): add users with a default password, change their full name and role in the
// table, deactivate, set a new default password, delete. Users replace the default with their own at the next sign-in; administrators do not change
// their own password (the one of .env is set there). The server keeps at least one active administrator.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/Icon";
import { MoreMenu } from "@/components/MoreMenu";
import { PasswordRules } from "@/components/PasswordRules";
import { RoleList } from "@/components/RoleList";
import { When } from "@/components/When";
import { useNotify } from "@/components/notify";
import { ROLE_LABEL, useCrumbs, useSession } from "@/components/session";
import { api, del, getJson } from "@/lib/api";
import { count } from "@/lib/format";
import { isStrong, MAX_PASSWORD } from "@/lib/password";

interface UserRow {
  username: string; name: string; role: string; active: boolean; created: string;
  must_change: boolean; last_login: string | null; last_seen: string | null;
}
interface RoleRow { id: string; label: string; description: string; permissions: string[] }

const PERM_TEXT: Record<string, string> = {
  "users.manage": "Manage users and roles", "audio.upload": "Upload audio and make tasks", "task.manage": "Assign people and delete tasks",
  "task.view_all": "See every task", "task.annotate": "Annotate packages", "task.review": "Accept or return packages",
  "asr.run": "Recognize speech", "data.export": "Download ZIPs", "hub.push": "Push to Hugging Face",
  "dataset.manage": "Import, check and delete datasets", "dataset.view_all": "See every dataset",
  "dataset.review": "Review dataset clips", "dataset.bulk_accept": "Accept all passing clips",
};

const PERM_ORDER = Object.keys(PERM_TEXT);

export default function UsersPage() {
  useCrumbs([["Administration", "/tools/admin"], ["Users and roles"]]);
  const { me, can } = useSession();
  const { notify, askConfirm } = useNotify();
  const router = useRouter();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [form, setForm] = useState({ username: "", name: "", role: "annotator", password: "" });
  const [err, setErr] = useState("");
  const [adding, setAdding] = useState(false);
  const addDlg = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (adding) addDlg.current?.showModal(); }, [adding]);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [envAdmin, setEnvAdmin] = useState("");
  const [view, setView] = useState({ q: "", role: "", status: "" });

  const load = useCallback(async () => {
    const j = await getJson<{ users: UserRow[]; roles: RoleRow[]; env_admin: string }>("/api/users");
    setUsers(j.users); setRoles(j.roles); setEnvAdmin(j.env_admin);
  }, []);
  useEffect(() => { if (!can("users.manage")) router.replace("/tasks"); else load().catch(e => notify(e.message, "error")); }, [can, router, load, notify]);

  const patch = async (username: string, changes: Record<string, unknown>, done: string) => {
    try { await api(`/api/users/${encodeURIComponent(username)}`, changes, "PATCH"); notify(done, "success"); }
    catch (e: any) { notify(e.message, "error"); }
    await load();
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    try {
      const u = await api("/api/users", { ...form, username: form.username.trim() });
      setForm({ username: "", name: "", role: form.role, password: "" });
      notify(u.must_change
        ? `${u.username} added as ${ROLE_LABEL[u.role]}. Give them the user name and the first password.`
        : `${u.username} added as ${ROLE_LABEL[u.role]}.`, "success");
      setAdding(false);
      await load();
    } catch (x: any) { setErr(x.message); }
  };

  const remove = async (u: UserRow) => {
    if (!await askConfirm(`Delete ${u.username}? Their name stays on the work they did. Deactivating keeps the account instead.`,
                          { title: "Delete user", ok: "Delete", danger: true })) return;
    try { await del(`/api/users/${encodeURIComponent(u.username)}`); notify(`${u.username} deleted.`, "success"); }
    catch (x: any) { notify(x.message, "error"); }
    await load();
  };

  const toggleActive = async (u: UserRow) => {
    if (u.active && !await askConfirm(`Deactivate ${u.username}? They are logged out and cannot log in until activated again. Their work stays.`,
                                      { title: "Deactivate user", ok: "Deactivate", danger: true })) return;
    patch(u.username, { active: !u.active }, `${u.username} ${u.active ? "deactivated" : "activated"}.`);
  };

  const ql = view.q.trim().toLowerCase();
  const shown = users.filter(u => (!ql || `${u.username} ${u.name}`.toLowerCase().includes(ql)) && (!view.role || u.role === view.role) &&
    (!view.status || (view.status === "active" ? u.active : view.status === "inactive" ? !u.active
                      : view.status === "default" ? u.active && u.must_change && u.role !== "admin" : !u.last_login)));
  const filtering = !!(ql || view.role || view.status);

  return (
    <section>
      <div className="panel headcard">
        <div className="task-head">
          <div><h2>Users and roles</h2></div>
          <div className="head-acts"><button onClick={() => { setErr(""); setAdding(true); }}><Icon name="plus" /> Add user</button></div>
        </div>
      </div>

      {adding && <dialog className="confirm" ref={addDlg} onClose={() => setAdding(false)}>
        <h3>Add user</h3>
        <form autoComplete="off" onSubmit={add}>
          <label className="fld"><span className="req">User name</span>
            <input autoFocus placeholder="sokha" autoCapitalize="none" value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} /></label>
          <label className="fld"><span>Full name</span>
            <input placeholder="Sok Sokha" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label className="fld"><span className="req">Role</span>
            <select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
              {roles.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select></label>
          <label className="fld"><span className="req">First password</span>
            <input type="password" autoComplete="new-password" maxLength={MAX_PASSWORD} value={form.password}
                   onChange={e => setForm({ ...form, password: e.target.value })} /></label>
          <PasswordRules password={form.password} username={form.username} />
          {form.role !== "admin" && <p className="muted">They choose their own password the first time they sign in.</p>}
          <div className="errmsg" role="alert">{err}</div>
          <div className="confirm-actions">
            <button type="button" className="sec" onClick={() => setAdding(false)}>Cancel</button>
            <button type="submit" disabled={!form.username.trim() || !isStrong(form.password, form.username)}>Add user</button>
          </div>
        </form>
      </dialog>}

      <div className="panel">
        <div className="filter-bar">
          <div className="search sm"><input type="search" placeholder="Search users" aria-label="Search users" value={view.q}
                                            onChange={e => setView(v => ({ ...v, q: e.target.value }))} />
            <button type="button" tabIndex={-1} aria-hidden="true"><Icon name="search" /></button></div>
          <select aria-label="Role" value={view.role} onChange={e => setView(v => ({ ...v, role: e.target.value }))}>
            <option value="">All roles</option>{roles.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select>
          <select aria-label="Status" value={view.status} onChange={e => setView(v => ({ ...v, status: e.target.value }))}>
            <option value="">Any status</option><option value="active">Active</option><option value="inactive">Deactivated</option>
            <option value="default">First password not changed</option><option value="never">Never signed in</option></select>
          {filtering && <button type="button" className="sec" onClick={() => setView({ q: "", role: "", status: "" })}>Clear</button>}
          <span className="spacer" />
          <span className="count-note">{filtering ? `${shown.length} of ${count(users.length, "user")}` : count(users.length, "user")}</span>
        </div>
        <div className="table-wrap">
          <table className="pkg-table user-table fit">
            <thead><tr><th>User name</th><th className="opt">Full name</th><th>Role</th><th className="opt">Status</th>
              <th className="opt">Last sign-in</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map(u => {
                const self = u.username === me.username;
                const fixedPw = self || u.username === envAdmin;
                return (
                  <tr key={u.username} className={u.active ? "" : "inactive"}>
                    <td><span className="u-name"><span className={`u-avatar r-${u.role}`} aria-hidden="true">{(u.name || u.username).trim()[0]?.toUpperCase()}</span>
                      <b>{u.username}</b>{self && <span className="pill">you</span>}</span></td>
                    <td className="opt"><NameField user={u} onSave={name => patch(u.username, { name }, `Full name of ${u.username} saved.`)} /></td>
                    <td><select className="u-role" aria-label={`Role of ${u.username}`} disabled={self} value={u.role}
                                onChange={e => patch(u.username, { role: e.target.value }, `${u.username} is now ${ROLE_LABEL[e.target.value]}.`)}>
                      {roles.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                    </select></td>
                    <td className="opt">{u.active ? <span className="st done">Active</span> : <span className="st skipped">Deactivated</span>}
                      {u.role !== "admin" && u.must_change && <div className="pkg-sub">First password not changed yet</div>}</td>
                    <td className="opt"><When at={u.last_login} none="Never" /></td>
                    <td><div className="acts end"><MoreMenu label="Manage">
                      <button onClick={() => router.push(`/activity?user=${encodeURIComponent(u.username)}`)}><Icon name="clock" /> See activity</button>
                      {!fixedPw && <button onClick={() => setPwFor(u.username)}><Icon name="lock" /> Set a new password</button>}
                      {!self && <button onClick={() => toggleActive(u)}><Icon name={u.active ? "eye-off" : "check-circle"} /> {u.active ? "Deactivate" : "Activate again"}</button>}
                      {!self && <button className="danger" onClick={() => remove(u)}><Icon name="trash" /> Delete</button>}
                    </MoreMenu></div></td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={6} className="empty">{filtering ? "No user matches. Clear the search to see everybody." : "No users yet."}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <details className="panel fold">
        <summary><b>What each role can do</b></summary>
        <div className="users-roles">
          <RoleList highlight={me.role} details={Object.fromEntries(roles.map(r => [r.id,
            <div className="role-perms" key={r.id}>{PERM_ORDER.filter(p => r.permissions.includes(p)).map(p =>
              <span key={p}>{PERM_TEXT[p] || p}</span>)}</div>]))} />
        </div>
      </details>

      {pwFor && <SetPassword username={pwFor} onClose={() => setPwFor(null)}
                             onSet={pw => { setPwFor(null); patch(pwFor, { password: pw }, `New password set for ${pwFor}.`); }} />}
    </section>
  );
}

/** The full name, edited in the table: saved on Enter or when the field loses focus (Esc = undo). */
function NameField({ user, onSave }: { user: UserRow; onSave: (name: string) => void }) {
  const [v, setV] = useState(user.name);
  useEffect(() => setV(user.name), [user.name]);
  const save = () => { const t = v.trim(); if (!t) setV(user.name); else if (t !== user.name) onSave(t); };
  return <input className="u-fullname" aria-label={`Full name of ${user.username}`} value={v} maxLength={200}
                onChange={e => setV(e.target.value)} onBlur={save}
                onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setV(user.name); }} />;
}

function SetPassword({ username, onClose, onSet }: { username: string; onClose: () => void; onSet: (pw: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [pw, setPw] = useState("");
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog className="confirm" ref={ref} onClose={onClose}>
      <h3>New password for {username}</h3>
      <p className="muted">They are signed out, sign in with this password, and then choose their own.</p>
      <label className="fld"><span>New password</span>
        <input type="password" autoComplete="new-password" autoFocus maxLength={MAX_PASSWORD} value={pw}
               onChange={e => setPw(e.target.value)} /></label>
      <PasswordRules password={pw} username={username} />
      <div className="confirm-actions">
        <button type="button" className="sec" onClick={onClose}>Cancel</button>
        <button type="button" disabled={!isStrong(pw, username)} onClick={() => onSet(pw)}>Set password</button>
      </div>
    </dialog>
  );
}
