import { useEffect, useRef, useState } from "react";
import { session } from "../session";
import { useStore } from "../store";
import { t, type Key } from "../i18n";
import type { Status } from "../net/protocol";
import { StatusDot } from "./StatusDot";

const OPTIONS: Status[] = ["available", "busy", "away", "invisible"];
const BUSY_MINUTES = [15, 30, 60];

/** Busy-duration rows + a custom 1-240 input, shared by the popover and the drawer. */
function BusyRow({ onPicked }: { onPicked: () => void }) {
  const [custom, setCustom] = useState("");
  const submit = () => {
    const m = Math.round(Number(custom));
    if (!(m >= 1 && m <= 240)) return;
    session.setStatus("busy", m);
    setCustom("");
    onPicked();
  };
  return (
    <>
      {BUSY_MINUTES.map((m) => (
        <li key={m}>
          <button aria-pressed={false} onClick={() => { session.setStatus("busy", m); onPicked(); }}>
            <StatusDot status="busy" />
            {t("status.busyFor", { m })}
          </button>
        </li>
      ))}
      <li>
        <form className="busy-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input value={custom} inputMode="numeric" maxLength={3} placeholder={t("status.custom")} aria-label={t("status.custom")}
            onChange={(e) => setCustom(e.target.value.replace(/[^0-9]/g, ""))} />
          <button className="btn" type="submit">{t("status.busyGo")}</button>
        </form>
      </li>
    </>
  );
}

export function StatusMenu({ drawer }: { drawer?: boolean }) {
  const status = useStore((s) => s.status);
  const statusUntil = useStore((s) => s.statusUntil);
  const myNote = useStore((s) => s.roster.get(s.meId)?.m ?? "");
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [now, setNow] = useState(Date.now());
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!statusUntil) return;
    setNow(Date.now()); // a freshly armed timer must not render against a stale mount-time clock
    const iv = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(iv);
  }, [statusUntil]);
  useEffect(() => {
    if (!open) return;
    // dismissal (ui-refresh #5): a pointerdown outside this menu (the trigger stays inside,
    // so its own click still toggles), Escape wherever focus is — including the trigger —
    // and any dialog taking the layer (Modal dispatches tilework:modal-open)
    const down = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus(); // focus returns to the trigger, wherever it was inside the menu
    };
    const modalOpen = () => setOpen(false);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("tilework:modal-open", modalOpen);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("tilework:modal-open", modalOpen);
    };
  }, [open]);
  const busyLeft = status === "busy" && statusUntil ? Math.max(0, Math.ceil((statusUntil - now) / 60000)) : null;
  const label = busyLeft !== null
    ? (busyLeft >= 1 ? t("status.busyIn", { m: busyLeft }) : t("status.busySoon"))
    : t(("status." + status) as Key);
  if (drawer) {
    // the drawer's always-open status picker: stacked rows, the busy durations and the note form
    return (
      <div className="status-menu drawer-status">
        <ul className="menu" id="status-menu-drawer">
          {OPTIONS.map((o) => (
            <li key={o}>
              <button aria-pressed={o === status} onClick={() => session.setStatus(o)}>
                <StatusDot status={o} />
                {t(("status." + o) as Key)}
              </button>
            </li>
          ))}
          <BusyRow onPicked={() => {}} />
          <li>
            <form className="note-form" onSubmit={(e) => { e.preventDefault(); session.note(note.trim()); setNote(""); }}>
              <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder={t("note.placeholder")} aria-label={t("note.label")} />
              <button className="btn" type="submit">{t("note.save")}</button>
              {myNote && <button className="btn" type="button" onClick={() => { session.note(""); setNote(""); }}>{t("note.clear")}</button>}
            </form>
          </li>
        </ul>
      </div>
    );
  }
  return (
    <div className="status-menu" ref={root}>
      <button ref={trigger} className="btn" aria-expanded={open} aria-controls="status-menu" onClick={() => { setNote(myNote); setOpen(!open); }} title={myNote || undefined}>
        <StatusDot status={status} />
        {label}
      </button>
      {open && (
        <ul className="menu" id="status-menu">
          {OPTIONS.map((o) => (
            <li key={o}>
              <button aria-pressed={o === status} onClick={() => { session.setStatus(o); setOpen(false); }}>
                <StatusDot status={o} />
                {t(("status." + o) as Key)}
              </button>
            </li>
          ))}
          <BusyRow onPicked={() => setOpen(false)} />
          <li>
            <form className="note-form" onSubmit={(e) => { e.preventDefault(); session.note(note.trim()); setOpen(false); }}>
              <input value={note} maxLength={60} onChange={(e) => setNote(e.target.value)} placeholder={t("note.placeholder")} aria-label={t("note.label")} />
              <button className="btn" type="submit">{t("note.save")}</button>
              {myNote && <button className="btn" type="button" onClick={() => { session.note(""); setNote(""); setOpen(false); }}>{t("note.clear")}</button>}
            </form>
          </li>
        </ul>
      )}
    </div>
  );
}
