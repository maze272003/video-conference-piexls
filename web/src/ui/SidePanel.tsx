import { useEffect, useMemo, useRef, useState } from "react";
import { session } from "../session";
import { getState, setState, useStore } from "../store";
import { t, type Key } from "../i18n";
import { AvatarCanvas } from "./AvatarEditor";
import { ChatIcon, EllipsisIcon, HandIcon, PinIcon, Pin2Icon, SendIcon, UsersIcon, XIcon } from "./Icons";
import { StatusDot } from "./StatusDot";

type Scope = { sc: "o" | "g" } | { sc: "d"; peer: number };

/** Gutter timestamp (render-only: ChatMsg.ts has carried `ts` since the protocol round).
 *  Pinned "en-GB" for a deterministic 24h "14:03": a host-locale 12h form ("02:05 PM")
 *  overflows the 44px gutter and locale drift would shuffle the screenshots (UX m2/m4). */
const hm = (ts: number) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function SidePanel() {
  // phones start with the map visible; the panel opens from its tab
  const [tab, setTab] = useState<"people" | "chat" | "">(() => (window.matchMedia?.("(max-width: 700px)").matches ? "" : "people"));
  const [scope, setScope] = useState<Scope>({ sc: "o" });
  const unread = useStore((s) => s.unread);
  useEffect(() => {
    if (tab === "chat") setState({ unread: 0 });
  }, [tab, unread]);
  return (
    <aside className={"side" + (tab ? " open" : "")}>
      <nav className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "people"} className={tab === "people" ? "on" : ""} onClick={() => setTab(tab === "people" ? "" : "people")} title={t("roster.title")}>
          <UsersIcon />
        </button>
        <button role="tab" aria-selected={tab === "chat"} className={tab === "chat" ? "on" : ""} onClick={() => setTab(tab === "chat" ? "" : "chat")} title={t("chat.title")}>
          <ChatIcon />
          {unread > 0 && tab !== "chat" && <b className="badge">{unread > 9 ? "9+" : unread}</b>}
        </button>
      </nav>
      {tab === "people" && <People onClose={() => setTab("")} onDm={(peer) => { setScope({ sc: "d", peer }); setTab("chat"); }} />}
      {tab === "chat" && <Chat scope={scope} setScope={setScope} onClose={() => setTab("")} />}
    </aside>
  );
}

function People({ onClose, onDm }: { onClose: () => void; onDm: (id: number) => void }) {
  const roster = useStore((s) => s.roster);
  const me = useStore((s) => s.meId);
  const [q, setQ] = useState("");
  // which person's overflow menu is open. The six former ~24px row buttons were too
  // cramped (and clipped on narrow screens), so two stay inline and the rest fold into
  // this menu; Escape, an outside pointerdown or any action closes it again.
  const [menu, setMenu] = useState<number | null>(null);
  useEffect(() => {
    if (menu === null) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    const down = (e: PointerEvent) => { if (!(e.target as HTMLElement | null)?.closest?.(".acts")) setMenu(null); };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", down); };
  }, [menu]);
  const list = useMemo(() => {
    const rank: Record<string, number> = { available: 0, busy: 1, away: 2, invisible: 3, offline: 4 };
    return [...roster.values()]
      .filter((p) => p.n.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : 0) || rank[a.s] - rank[b.s] || a.n.localeCompare(b.n));
  }, [roster, q, me]);
  const online = [...roster.values()].filter((p) => p.s !== "offline").length;
  return (
    <section className="panel" aria-label={t("roster.title")}>
      <header className="panel-head">
        <div className="panel-titles">
          <h2>{t("roster.title")} <small>{online}</small></h2>
        </div>
        <button className="close-x" onClick={onClose} aria-label={t("people.close")} title={t("people.close")}><XIcon size={16} /></button>
      </header>
      <input className="search" placeholder={t("people.search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("people.search")} />
      <ul className="people" tabIndex={0} aria-label={t("roster.title")}>
        {list.map((p) => (
          <li key={p.id}>
            <AvatarCanvas av={p.av} size={1} />
            <div className="who">
              <span className="nm">{p.n}{p.id === me && <em> ({t("hud.you")})</em>}{p.h === 1 && <span role="img" aria-label={t("hand.raised")}><HandIcon size={14} /></span>}</span>
              <span className="st"><StatusDot status={p.s} />{t(("status." + p.s) as Key)}{p.r === "admin" ? " · admin" : ""}</span>
              {p.m && <span className="note">{p.m}</span>}
            </div>
            {p.id !== me && p.s !== "offline" && (
              <div className="acts">
                <button title={t("roster.locate")} aria-label={`${t("roster.locate")} ${p.n}`} onClick={() => session.locate(p.id)}><PinIcon /></button>
                <button title={t("roster.dm")} aria-label={`${t("roster.dm")} ${p.n}`} onClick={() => onDm(p.id)}><ChatIcon /></button>
                <button className="more" aria-expanded={menu === p.id} aria-haspopup="menu" aria-controls={"row-menu-" + p.id} aria-label={t("people.more", { name: p.n })} title={t("people.more", { name: p.n })}
                  onClick={() => setMenu(menu === p.id ? null : p.id)}><EllipsisIcon size={16} /></button>
                {/* the menu items stay in the DOM and are toggled with a class (display:none
                    removes them from the a11y tree and the tab order until opened, so the
                    closed menu is inert for keyboard and screen-reader users) — the
                    browser suite opens the menu through its real button before clicking
                    an item (a programmatic click on the hidden item proves nothing) */}
                <ul className={"menu row-menu" + (menu === p.id ? " open" : "")} id={"row-menu-" + p.id} role="menu" aria-label={t("people.more", { name: p.n })}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    setMenu(null);
                    (e.currentTarget.parentElement?.querySelector("button.more") as HTMLElement | null)?.focus();
                  }}>
                  <li><button role="menuitem" onClick={() => { setMenu(null); session.follow(p.id); }} aria-label={`${t("follow.action")} ${p.n}`}>{t("follow.action")}</button></li>
                  <li><button role="menuitem" onClick={() => { setMenu(null); session.goToPerson(p.id); }} aria-label={`${t("go.action")} ${p.n}`}>{t("go.action")}</button></li>
                  <li><button role="menuitem" onClick={() => { setMenu(null); session.wave(p.id); }} aria-label={`${t("wave.action")} ${p.n}`}>{t("wave.action")}</button></li>
                  <li><button role="menuitem" onClick={() => { setMenu(null); session.lead(p.id); }} aria-label={`${t("follow.lead")} ${p.n}`}>{t("follow.lead")}</button></li>
                </ul>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Chat({ scope, setScope, onClose }: { scope: Scope; setScope: (s: Scope) => void; onClose: () => void }) {
  const chat = useStore((s) => s.chat);
  const roster = useStore((s) => s.roster);
  const me = useStore((s) => s.meId);
  const conv = useStore((s) => s.conv);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const peer = scope.sc === "d" ? scope.peer : 0;
  const msgs = chat.filter((m) => {
    if (scope.sc === "o") return m.sc === "o";
    if (scope.sc === "g") return m.sc === "g";
    return m.sc === "d" && (m.from === peer || m.to === peer);
  });
  // Braces: Chrome 154+ returns a Promise from scrollIntoView, and an effect must return a cleanup or nothing.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, scope]);
  const name = (id: number) => roster.get(id)?.n ?? "?";
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    session.chat(scope.sc, v, scope.sc === "d" ? scope.peer : undefined);
    setText("");
  };
  const dmPeers = [...new Set(getState().chat.filter((m) => m.sc === "d").map((m) => (m.from === me ? m.to! : m.from)))];
  // the panel already filters by scope; say which one is active so "Office" is never a mystery tab
  const scopeLine = scope.sc === "d"
    ? t("chat.scope.dm", { name: name(scope.peer) })
    : t("chat.scope", { scope: (scope.sc === "o" ? t("chat.office") : t("chat.conversation")).toLowerCase() });
  return (
    <section className="panel chat" aria-label={t("chat.title")}>
      <header className="panel-head">
        <div className="panel-titles">
          <h2>{t("chat.title")}</h2>
          <p className="scope-line">{scopeLine}</p>
        </div>
        <button className="close-x" onClick={onClose} aria-label={t("chat.close")} title={t("chat.close")}><XIcon size={16} /></button>
      </header>
      <div className="chips">
        <button className={"chip" + (scope.sc === "o" ? " on" : "")} onClick={() => setScope({ sc: "o" })}>{t("chat.office")}</button>
        <button className={"chip" + (scope.sc === "g" ? " on" : "")} onClick={() => setScope({ sc: "g" })}>{t("chat.conversation")}</button>
        {dmPeers.map((id) => (
          <button key={id} className={"chip" + (scope.sc === "d" && scope.peer === id ? " on" : "")} onClick={() => setScope({ sc: "d", peer: id })}>{name(id)}</button>
        ))}
        {scope.sc === "d" && !dmPeers.includes(scope.peer) && <button className="chip on">{name(scope.peer)}</button>}
      </div>
      <div className="msgs" role="log" tabIndex={0} aria-label={t("chat.title")} aria-live="polite">
        {scope.sc === "g" && !conv && <p className="muted">{t("chat.noConv")}</p>}
        {/* the no-conversation hint is more specific — skip the generic empty line under it */}
        {msgs.length === 0 && !(scope.sc === "g" && !conv) && <p className="chat-empty">{t("chat.empty")}</p>}
        {msgs.map((m, i) => {
          // Discord-style grouping: a message continues its sender's previous message when
          // it lands within 7 minutes of it; otherwise it starts a group that repeats the
          // name header. Render-only — the message shape and protocol are untouched.
          const prev = i > 0 ? msgs[i - 1] : undefined;
          const cont = !!prev && prev.from === m.from && m.ts - prev.ts < 7 * 60_000;
          const name = m.from === me ? t("media.you") : roster.get(m.from)?.n ?? m.n ?? "?";
          // hover actions reuse the two affordances the panel already has: DM scope
          // (reply-to) and goToPerson (walk-to). They need a live roster entry.
          const acts = m.from !== me && roster.get(m.from);
          return (
            <div key={m.id} className={"msg" + (m.from === me ? " mine" : "") + (cont ? " cont" : " group-start")}>
              <time dateTime={new Date(m.ts).toISOString()}>{hm(m.ts)}</time>
              <div className="msg-body">
                {!cont && <b>{name}</b>}
                <span>{m.text}</span>
              </div>
              {acts && (
                <div className="msg-acts">
                  <button aria-label={`${t("roster.dm")} ${name}`} title={`${t("roster.dm")} ${name}`} onClick={() => setScope({ sc: "d", peer: m.from })}><ChatIcon /></button>
                  <button aria-label={`${t("go.action")} ${name}`} title={`${t("go.action")} ${name}`} onClick={() => session.goToPerson(m.from)}><Pin2Icon /></button>
                </div>
              )}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={send}>
        {/* conversation chat needs a conversation: say so instead of silently dropping the message */}
        <input value={text} maxLength={500} disabled={scope.sc === "g" && !conv} onChange={(e) => setText(e.target.value)} placeholder={scope.sc === "g" && !conv ? t("chat.noConv") : scope.sc === "d" ? t("chat.dmWith", { name: name(scope.peer) }) : t("chat.placeholder")} aria-label={t("chat.placeholder")} />
        <button aria-label={t("chat.send")} disabled={scope.sc === "g" && !conv}><SendIcon /></button>
      </form>
    </section>
  );
}
