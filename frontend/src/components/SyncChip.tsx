"use client";
// Tells whether the work of this browser is saved online, so that the other browsers of the person have it too.
import { useEffect, useState } from "react";
import { onSync, syncNow } from "../../../local/sync.js";
import { Icon } from "./Icon";

export function SyncChip() {
  const [s, setS] = useState<{ state: string; text: string; why: string }>({ state: "busy", text: "", why: "" });
  useEffect(() => { const off = onSync(setS); return () => { off(); }; }, []);
  if (!s.text) return null;
  return <button type="button" className={`sync-chip ${s.state}`} title={s.why || "Your work is the same in every browser where you sign in"} onClick={() => syncNow()}>
    <Icon name={s.state === "ok" ? "check" : s.state === "bad" ? "alert" : "loader"} className={s.state === "busy" ? "spin" : ""} /> <span role="status">{s.text}</span></button>;
}
