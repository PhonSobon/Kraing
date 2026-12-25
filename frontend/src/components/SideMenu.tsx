"use client";
// The left menu. A click on a tool opens the list of its features below it, and a second click closes it; the page stays.
// The tool you are in is open from the start.
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toolsFor, whereIs } from "@/lib/tools";
import { Icon } from "./Icon";
import { useSession } from "./session";

export function SideMenu() {
  const { can } = useSession();
  const path = usePathname();
  const here = whereIs(path, useSearchParams().toString());
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  useEffect(() => { if (here.tool) setOpened(o => ({ ...o, [here.tool!]: true })); }, [here.tool]);
  return (
    <div className="side-menu">
      <Link className={`nav-item${path === "/tools" ? " on" : ""}`} href="/tools"><Icon name="dashboard" /> All tools</Link>
      {toolsFor(can).map(t => {
        const open = !!opened[t.id];
        return (
          <div key={t.id} className={`nav-tool${open ? " open" : ""}`}>
            <button type="button" className={`nav-item${here.tool === t.id && (!open || !here.href) ? " on" : ""}`} aria-expanded={open}
                    onClick={() => setOpened(o => ({ ...o, [t.id]: !open }))}>
              <Icon name={t.icon} /> {t.name} <span className="caret"><Icon name="chevron-right" /></span></button>
            {open && <div className="nav-sub">
              {t.features.map(f => f.external
                ? <a key={f.href} className="nav-item" href={f.href}>{f.label}</a>
                : <Link key={f.href} className={`nav-item${here.href === f.href ? " on" : ""}`} href={f.href}
                        aria-current={here.href === f.href ? "page" : undefined}>{f.label}</Link>)}
            </div>}
          </div>
        );
      })}
    </div>
  );
}
