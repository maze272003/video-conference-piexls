import { useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { t, type Key } from "../i18n";
import { StatusDot } from "./StatusDot";
import type { PublicStatus } from "../net/protocol";

type Group = "online" | "away" | "offline";
type Row = { id: number; name: string; role?: string; group: Group; status: string; workspace?: string };

/** Informational member rows for the sidebar (no roster actions — those live in the
 *  right-hand people/chat panel). Presence = status-colored dot + text, never color alone. */
export function MemberDirectory({ orgSlug, onRetry }: { orgSlug: string; onRetry?: () => void }) {
  // narrow selectors: presence ticks must not re-render unrelated sections (spec §8)
  const members = useStore((s) => (s.dir && s.dir.orgSlug === orgSlug ? s.dir.members : null));
  const membersFailed = useStore((s) => !!(s.dir && s.dir.orgSlug === orgSlug && s.dir.membersFailed));
  const presence = useStore((s) => (s.dir && s.dir.orgSlug === orgSlug ? s.dir.presence : null));
  const meId = useStore((s) => s.meId);
  const [q, setQ] = useState("");
  const listRef = useRef<HTMLUListElement>(null);

  const { online, away, offline } = useMemo(() => {
    const groups: Record<Group, Row[]> = { online: [], away: [], offline: [] };
    const byId = new Map((presence ?? []).map((p) => [p.userId, p]));
    for (const m of members ?? []) {
      const p = byId.get(m.id);
      const status = p ? p.status : "offline";
      const group: Group = status === "available" || status === "busy" ? "online" : status === "away" ? "away" : "offline";
      groups[group].push({ id: m.id, name: m.name, role: m.role, group, status, workspace: p?.workspace });
    }
    const qn = q.trim().toLowerCase();
    const match = (r: Row) => !qn || r.name.toLowerCase().includes(qn) || (r.workspace ?? "").toLowerCase().includes(qn);
    const sort = (a: Row, b: Row) => (a.id === meId ? -1 : b.id === meId ? 1 : a.name.localeCompare(b.name));
    for (const key of ["online", "away", "offline"] as const) groups[key] = groups[key].filter(match).sort(sort);
    return groups;
  }, [members, presence, q, meId]);

  const statusKey = (s: string): Key => ("status." + s) as Key;
  const loading = members === null;
  const total = online.length + away.length + offline.length;

  if (orgSlug === "") return null;
  return (
    <div className="mb-dir">
      <input
        className="sb-search"
        type="search"
        placeholder={t("nav.searchMembers")}
        aria-label={t("nav.searchMembers")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setQ("");
          if (e.key === "Enter") listRef.current?.querySelector<HTMLElement>("li")?.focus();
        }}
      />
      {loading && <p className="sb-note muted">{t("admin.loading")}</p>}
      {membersFailed && members !== null && members.length === 0 && (
        <button className="sb-note sb-retry" role="alert" onClick={() => onRetry?.()}>
          {t("nav.loadError")} · {t("nav.retry")}
        </button>
      )}
      {members !== null && total === 0 && !membersFailed && <p className="sb-note muted">{t("nav.emptyMembers")}</p>}
      {q.trim() && total > 0 && (
        <p className="sb-note muted" aria-live="polite">{t("nav.resultsCount", { n: total })}</p>
      )}
      {q.trim() && total === 0 && members !== null && members.length > 0 && (
        <p className="sb-note muted" aria-live="polite">{t("nav.searchNoResults", { q: q.trim() })}</p>
      )}
      {([["nav.groupOnline", online], ["nav.groupAway", away], ["nav.groupOffline", offline]] as const).map(([labelKey, rows]) => rows.length === 0 ? null : (
        <div key={labelKey} className="mb-group">
          <h2 className="sb-sub">{t(labelKey as Key)} <small className="sb-muted">{rows.length}</small></h2>
          <ul className="sb-list" ref={labelKey === "nav.groupOnline" ? listRef : undefined}>
            {rows.map((m) => (
              <li key={m.id} tabIndex={-1}>
                <span className="sb-item static">
                  <span className="mb-ava" aria-hidden="true">{m.name.slice(0, 1).toUpperCase()}</span>
                  <span className="sb-label">
                    <span className="mb-name">{m.name}{m.id === meId && <em> ({t("hud.you")})</em>}</span>
                    <span className="mb-meta">
                      <StatusDot status={m.status as PublicStatus} />
                      {t(statusKey(m.status))}
                      {m.workspace ? ` · ${m.workspace}` : ""}
                      {(m.role === "owner" || m.role === "admin") ? ` · ${t(m.role === "owner" ? "on.ownerRole" : "on.adminRole")}` : ""}
                    </span>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
