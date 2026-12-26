"use client";
// Activity (Administrator only): every user with their status and how much they did, and the full log with filters.
// Refreshes every 30 s while the page is on the screen. The log says who, what, when and how much, never file names or text.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { saveFile, today } from "../../../../../local/db.js";
import { DateRangePicker } from "@/components/DateRangePicker";
import { Icon } from "@/components/Icon";
import { Pager } from "@/components/Pager";
import { When } from "@/components/When";
import { useNotify } from "@/components/notify";
import { ROLE_LABEL, useCrumbs, useSession } from "@/components/session";
import { getJson } from "@/lib/api";

type Status = "online" | "offline" | "never" | "default_password" | "deactivated";
interface UserStatus {
  username: string; name: string; role: string; active: boolean; status: Status; must_change: boolean;
  last_login: string | null; last_seen: string | null; last_action: string | null;
  actions_today: number; actions_week: number; reviewed_today: number; failed_today: number;
}
interface Overview {
  users: UserStatus[]; actions: { id: string; label: string }[];
  totals: { users: number; online: number; active_today: number; idle_today: number; default_password: number;
            never: number; failed_today: number; by_role: Record<string, number> };
}
interface Entry { id: number; at: string; username: string; role: string; action: string; label: string;
                  detail: string; ok: boolean; ip: string; count: number }
interface Log { entries: Entry[]; total: number; page: number; pages: number }

const STATUS: Record<Status, [string, string]> = {
  online: ["Online", "done"], offline: ["Away", ""], never: ["Never signed in", "error"],
  default_password: ["First password", "running"], deactivated: ["Deactivated", "skipped"],
};
/** The first moment of a day, or of the next one, in this person's time zone. */
const moment = (day: string, add = 0) => { if (!day) return ""; const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d + add).toISOString(); };
const NO_FILTER = { username: "", role: "", action: "", since: "", until: "", q: "" };

export default function ActivityPage() {
  useCrumbs([["Administration", "/tools/admin"], ["Activity"]]);
  const { can } = useSession();
  const { notify } = useNotify();
  const router = useRouter();
  const [over, setOver] = useState<Overview | null>(null);
  const [log, setLog] = useState<Log | null>(null);
  const [filter, setFilter] = useState(NO_FILTER);
  const [page, setPage] = useState(1);
  const [per, setPer] = useState(25);
  const [userView, setUserView] = useState({ role: "", status: "", q: "" });

  useEffect(() => {   // /activity?user=ana (from Users and roles)
    const u = new URLSearchParams(location.search).get("user");
    if (u) setFilter(f => ({ ...f, username: u }));
  }, []);

  const loadOverview = useCallback(() => getJson<Overview>("/api/activity/overview?today=" + moment(today())).then(setOver), []);
  const ask = useCallback((page: number, per: number) => getJson<Log>("/api/activity?" + new URLSearchParams({
    ...filter, since: moment(filter.since), until: moment(filter.until, 1), page: String(page), per: String(per) })), [filter]);
  const loadLog = useCallback(() => ask(page, per).then(setLog), [ask, page, per]);

  /** The lines of the chosen filters as a table for Excel. */
  const download = async () => {
    try {
      const rows: Entry[] = [];
      for (let p = 1, all = 1; p <= all && p <= 20; p++) { const l = await ask(p, 1000); all = l.pages; rows.push(...l.entries); }
      const cell = (v: unknown) => { const t = String(v ?? ""); return `"${(/^[=+\-@\t]/.test(t) ? "'" + t : t).replaceAll('"', '""')}"`; };
      const table = [["Time", "User", "Role", "Action", "Details", "Times", "Allowed", "IP address"],
        ...rows.map(e => [new Date(e.at).toLocaleString("sv-SE"), e.username, ROLE_LABEL[e.role] || e.role, e.label, e.detail, e.count, e.ok ? "yes" : "no", e.ip])];
      saveFile(new Blob(["\ufeff" + table.map(r => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }), `kraing-activity-${today()}.csv`);
    } catch (e: any) { notify(e.message, "error"); }
  };

  useEffect(() => {
    if (!can("users.manage")) { router.replace("/tools"); return; }
    const all = () => Promise.all([loadOverview(), loadLog()]).catch(e => notify(e.message, "error"));
    all();
    const t = setInterval(() => { if (document.visibilityState === "visible") all(); }, 30000);
    return () => clearInterval(t);
  }, [can, router, loadOverview, loadLog, notify]);

  const set = (k: keyof typeof NO_FILTER, v: string) => { setFilter(f => ({ ...f, [k]: v })); setPage(1); };
  const showUser = (username: string) => {
    set("username", username);
    document.getElementById("actLog")?.scrollIntoView({ behavior: "smooth" });
  };

  const users = useMemo(() => (over?.users || []).filter(u =>
    (!userView.role || u.role === userView.role) &&
    // the same rules as the cards' counts
    (!userView.status || (userView.status === "idle" ? u.active && u.actions_today === 0
                          : userView.status === "default_password" ? u.active && u.must_change
                          : u.active && u.status === userView.status)) &&
    (!userView.q || `${u.username} ${u.name}`.toLowerCase().includes(userView.q.toLowerCase()))), [over, userView]);

  if (!over) return <div className="boot muted">Loading…</div>;
  const t = over.totals;
  const cards: { label: string; value: number; tone?: string; status?: string }[] = [
    { label: "Active accounts", value: t.users },
    { label: "Online now", value: t.online, tone: "ok", status: "online" },
    { label: "Worked today", value: t.active_today, tone: "ok" },
    { label: "No activity today", value: t.idle_today, tone: t.idle_today ? "warn" : "", status: "idle" },
    { label: "First password", value: t.default_password, tone: t.default_password ? "warn" : "", status: "default_password" },
    { label: "Never signed in", value: t.never, tone: t.never ? "warn" : "", status: "never" },
    { label: "Wrong passwords today", value: t.failed_today, tone: t.failed_today ? "err" : "" },
  ];

  return (
    <section className="activity">
      <div className="panel headcard act-head">
        <div>
          <h2>Activity</h2>
        </div>
        <button className="sec" onClick={() => Promise.all([loadOverview(), loadLog()]).catch(e => notify(e.message, "error"))}>
          <Icon name="restore" /> Refresh</button>
      </div>

      <div className="act-cards">
        {cards.map(c => (
          <button key={c.label} type="button" className={`act-card ${c.tone || ""}${c.status && userView.status === c.status ? " on" : ""}`}
                  disabled={!c.status} onClick={() => c.status && setUserView(v => ({ ...v, status: v.status === c.status ? "" : c.status! }))}>
            <b>{c.value}</b><span>{c.label}</span>
          </button>
        ))}
      </div>

      <div className="panel">
        <div className="act-bar">
          <b className="sec-title">Users</b>
          <span style={{ flex: 1 }} />
          <div className="act-roles">
            <button type="button" className={`chip${!userView.role ? " on" : ""}`} onClick={() => setUserView(v => ({ ...v, role: "" }))}>All roles</button>
            {Object.entries(t.by_role).map(([r, n]) => (
              <button type="button" key={r} className={`chip${userView.role === r ? " on" : ""}`}
                      onClick={() => setUserView(v => ({ ...v, role: v.role === r ? "" : r }))}>{ROLE_LABEL[r] || r} <span>{n}</span></button>
            ))}
          </div>
          {(userView.role || userView.status || userView.q) && <button type="button" className="sec" onClick={() => setUserView({ role: "", status: "", q: "" })}>Clear</button>}
          <input type="search" placeholder="Search users" aria-label="Search users" value={userView.q} onChange={e => setUserView(v => ({ ...v, q: e.target.value }))} />
        </div>
        <div className="table-wrap">
          <table className="pkg-table act-table fit">
            <thead><tr><th>User</th><th>Status</th><th className="opt">Last seen</th><th className="opt">Last work</th>
              <th className="num">Actions today</th><th className="num opt">Pages reviewed today</th><th className="num opt">Actions in 7 days</th><th className="num opt">Wrong passwords</th><th><span className="sr-only">Log</span></th></tr></thead>
            <tbody>
              {users.map(u => {
                const [label, cls] = STATUS[u.status];
                const idle = u.active && u.actions_today === 0;
                return (
                  <tr key={u.username} className={u.active ? "" : "inactive"}>
                    <td><b>{u.name}</b><div className="pkg-sub">{ROLE_LABEL[u.role] || u.role}</div></td>
                    <td><span className={`st ${cls}`}>{label}</span>
                      {u.must_change && u.status !== "default_password" && <div className="pkg-sub">First password not changed yet</div>}</td>
                    <td className="opt"><When at={u.last_seen} none="Never" /></td>
                    <td className="opt"><When at={u.last_action} none="Nothing yet" /></td>
                    <td className={`num${idle ? " idle" : ""}`}>{u.actions_today}</td>
                    <td className="num opt">{u.reviewed_today}</td>
                    <td className="num opt">{u.actions_week}</td>
                    <td className={`num opt${u.failed_today ? " bad" : ""}`}>{u.failed_today}</td>
                    <td><div className="acts end"><button className="sec small" aria-label={`Log of ${u.name}`} onClick={() => showUser(u.username)}>Log</button></div></td>
                  </tr>
                );
              })}
              {!users.length && <tr><td colSpan={9} className="empty">No user matches.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel" id="actLog">
        <b className="sec-title act-log-title">What was done</b>
        <div className="act-filters">
          <select aria-label="User" value={filter.username} onChange={e => set("username", e.target.value)}>
            <option value="">Every user</option>
            {over.users.map(u => <option key={u.username} value={u.username}>{u.name} ({u.username})</option>)}
          </select>
          <select aria-label="Role" value={filter.role} onChange={e => set("role", e.target.value)}>
            <option value="">Every role</option>
            {Object.keys(t.by_role).map(r => <option key={r} value={r}>{ROLE_LABEL[r] || r}</option>)}
          </select>
          <select aria-label="Action" value={filter.action} onChange={e => set("action", e.target.value)}>
            <option value="">Every action</option>
            {over.actions.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
          <DateRangePicker label="Log dates" since={filter.since} until={filter.until} max={today()}
                           onChange={(since, until) => { setFilter(f => ({ ...f, since, until })); setPage(1); }} />
          <input type="search" placeholder="Search details" aria-label="Search details" value={filter.q} onChange={e => set("q", e.target.value)} />
          <button type="button" className="sec small" disabled={JSON.stringify(filter) === JSON.stringify(NO_FILTER)}
                  onClick={() => { setFilter(NO_FILTER); setPage(1); }}>Clear</button>
          <button type="button" className="sec small" onClick={download}><Icon name="download" /> Download for Excel</button>
        </div>
        <div className="table-wrap">
          <table className="pkg-table act-table fit">
            <thead><tr><th>Time</th><th>User</th><th>Action</th><th className="opt">Details</th><th className="opt">IP address</th></tr></thead>
            <tbody>
              {log?.entries.map(e => (
                <tr key={e.id} className={e.ok ? "" : "refused"}>
                  <td><When at={e.at} /></td>
                  <td><button type="button" className="link" title="Show only this user" onClick={() => set("username", e.username)}>{e.username}</button></td>
                  <td>{e.label}{e.count > 1 && <span className="pill">{e.count} times</span>}{!e.ok && e.action !== "login.failed" && <div><span className="st error">Refused</span></div>}</td>
                  <td className="act-detail opt">{e.detail}</td>
                  <td className="muted opt">{e.ip}</td>
                </tr>
              ))}
              {log && !log.entries.length && <tr><td colSpan={5} className="empty">Nothing logged for these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        {log && <Pager page={log.page} pages={log.pages} onPage={setPage} label={`${log.total} entries`}
                       perPage={per} perOptions={[25, 50, 100, 200]} onPer={n => { setPer(n); setPage(1); }} />}
      </div>
    </section>
  );
}
