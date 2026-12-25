"use client";
// "More": the actions of a page that are not the next step. Each child is a <button>; a click on one closes the menu.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

export function MoreMenu({ label = "More", children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="more" ref={box}>
      <button type="button" className="sec" aria-expanded={open} onClick={() => setOpen(o => !o)}>{label} <Icon name="chevron-right" /></button>
      {open && <div className="more-list" onClick={e => { if ((e.target as Element).closest("button")) setOpen(false); }}>{children}</div>}
    </div>
  );
}
