"use client";
// The left menu: the tools, and below the tool you are in, its features. Only one tool is open at a time.
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { toolsFor, whereIs } from "@/lib/tools";
import { Icon } from "./Icon";
import { useSession } from "./session";

export function SideMenu() {
  const { can } = useSession();
  const path = usePathname();
  const here = whereIs(path, useSearchParams().toString());
  return (
    <div className="side-menu">
      <Link className={`nav-item${path === "/tools" ? " on" : ""}`} href="/tools"><Icon name="dashboard" /> All tools</Link>
      {toolsFor(can).map(t => {
        const open = here.tool === t.id;
        return (
          <div key={t.id} className={`nav-tool${open ? " open" : ""}`}>
            <Link className={`nav-item${open && !here.href ? " on" : ""}`} href={`/tools/${t.id}`} aria-expanded={open}>
              <Icon name={t.icon} /> {t.name} <span className="caret"><Icon name="chevron-right" /></span></Link>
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
