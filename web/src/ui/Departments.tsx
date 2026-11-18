import { useEffect, useState } from "react";
import { useStore } from "../store";
import { t, type Key } from "../i18n";

interface Department {
  id: number;
  slug: string;
  name: string;
}

interface DeptMember {
  userId: number;
  name: string;
  role: string;
}

/** Department management: create, rename, archive, and manage members (admins only). */
export function Departments() {
  const activeOrg = useStore((s) => s.activeOrg);
  const myRole = activeOrg?.myRole ?? "";
  const canManage = myRole === "owner" || myRole === "admin";
  const [departments, setDepartments] = useState<Department[] | null>(null);
  const [err, setErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [openDept, setOpenDept] = useState<Department | null>(null);

  const load = async () => {
    if (!activeOrg) return;
    const r = await fetch("/api/orgs/" + activeOrg.slug + "/departments");
    if (!r.ok) { setErr(t("dept.loadError")); setDepartments([]); return; }
    const j = (await r.json()) as { departments: Department[] };
    setDepartments(j.departments);
  };
  useEffect(() => { void load(); }, [activeOrg]);

  const archive = async (dept: Department) => {
    if (!confirm(t("dept.archiveConfirm"))) return;
    const r = await fetch("/api/orgs/" + activeOrg!.slug + "/departments/" + dept.slug, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: dept.name }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setErr(j.error ?? t("dept.error"));
      return;
    }
    setOpenDept(null);
    await load();
  };

  return (
    <section className="dept-section" aria-label={t("dept.title")}>
      <div className="dept-head">
        <h2>{t("dept.title")}</h2>
        {canManage && <button className="primary" onClick={() => setCreating(true)}>{t("dept.create")}</button>}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {departments === null && <p className="muted">{t("admin.loading")}</p>}
      {departments !== null && departments.length === 0 && <p className="muted">{t("dept.empty")}</p>}
      <ul className="dept-list">
        {(departments ?? []).map((d) => (
          <li key={d.id}>
            <button className="dept-row" onClick={() => setOpenDept(d)}>
              {d.name} <small className="muted">/{d.slug}</small>
            </button>
          </li>
        ))}
      </ul>
      {creating && canManage && (
        <DeptForm activeOrg={activeOrg!} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); void load(); }} />
      )}
      {openDept && (
        <DeptDetail activeOrg={activeOrg!} dept={openDept} canManage={canManage}
          onClose={() => setOpenDept(null)} onChanged={() => void load()}
          onArchive={() => void archive(openDept)} />
      )}
    </section>
  );
}

function DeptForm(props: { activeOrg: { slug: string }; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = (slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/orgs/" + props.activeOrg.slug + "/departments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), slug: preview || undefined }),
    });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    if (!r.ok) {
      const key: Partial<Record<string, Key>> = {
        "slug already in use": "on.slugTaken",
        "name must have 2 to 60 characters": "on.nameRange",
      };
      setErr(j.error && key[j.error] ? t(key[j.error]!) : j.error ?? t("dept.error"));
      setBusy(false);
      return;
    }
    props.onSaved();
  };

  return (
    <form className="dept-form" onSubmit={submit}>
      <h3>{t("dept.create")}</h3>
      <label className="field">
        <span>{t("dept.name")}</span>
        <input autoFocus maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>{t("dept.slugLabel")}</span>
        <input maxLength={63} placeholder={preview} value={slug} onChange={(e) => setSlug(e.target.value)} />
        <small className="slug-preview">{t("on.urlPreview", { url: "/organizations/…/departments/" + (preview || "…") })}</small>
      </label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="primary" disabled={busy || !name.trim()}>{t("note.save")}</button>
      <button type="button" className="btn" onClick={props.onClose}>{t("keys.close")}</button>
    </form>
  );
}

function DeptDetail(props: {
  activeOrg: { slug: string };
  dept: Department;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
  onArchive: () => void;
}) {
  const [members, setMembers] = useState<DeptMember[] | null>(null);
  const [err, setErr] = useState("");
  const [addUserId, setAddUserId] = useState("");
  const [eligibles, setEligibles] = useState<DeptMember[]>([]);

  const loadMembers = async () => {
    const r = await fetch("/api/orgs/" + props.activeOrg.slug + "/departments/" + props.dept.slug + "/members");
    if (!r.ok) { setErr(t("dept.loadError")); return; }
    const j = (await r.json()) as { members: DeptMember[] };
    setMembers(j.members);
  };
  useEffect(() => { void loadMembers(); }, [props.dept.slug]);

  const loadEligibles = async () => {
    if (!props.canManage) return;
    const r = await fetch("/api/orgs/" + props.activeOrg.slug + "/members");
    if (!r.ok) return;
    const j = (await r.json()) as { members: { id: number; name: string }[] };
    const inDept = new Set((members ?? []).map((m) => m.userId));
    setEligibles(j.members.filter((m) => !inDept.has(m.id)).map((m) => ({ userId: m.id, name: m.name, role: "member" })));
  };
  useEffect(() => { void loadEligibles(); }, [props.canManage, props.activeOrg.slug]);

  const add = async (userId: number) => {
    if (!userId) return;
    setErr("");
    const r = await fetch("/api/orgs/" + props.activeOrg.slug + "/departments/" + props.dept.slug + "/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setErr(j.error ?? t("dept.error"));
      return;
    }
    await loadMembers();
  };

  const remove = async (userId: number) => {
    if (!confirm(t("dept.removeConfirm"))) return;
    const r = await fetch("/api/orgs/" + props.activeOrg.slug + "/departments/" + props.dept.slug + "/members/" + userId, { method: "DELETE" });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setErr(j.error ?? t("dept.error"));
      return;
    }
    await loadMembers();
  };

  return (
    <div className="dept-detail">
      <div className="dept-head">
        <h3>{props.dept.name} <small className="muted">/{props.dept.slug}</small></h3>
        <button className="btn" onClick={props.onClose}>{t("keys.close")}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <h4>{t("dept.members")}</h4>
      {members === null && <p className="muted">{t("admin.loading")}</p>}
      <ul className="dept-list">
        {(members ?? []).map((m) => (
          <li key={m.userId} className="dept-row">
            {m.name} <small className="muted">{t(m.role === "admin" ? "admin.role.admin" : "admin.role.member")}</small>
            {props.canManage && (
              <button className="btn" onClick={() => void remove(m.userId)}>{t("admin.remove")}</button>
            )}
          </li>
        ))}
        {members !== null && members.length === 0 && <li className="muted">{t("dept.empty")}</li>}
      </ul>
      {props.canManage && (
        <label className="field">
          <span>{t("dept.addMember")}</span>
          <select value={addUserId} onChange={(e) => setAddUserId(e.target.value)}>
            <option value="">{t("dept.pickMember")}</option>
            {eligibles.map((m) => (
              <option key={m.userId} value={m.userId}>{m.name}</option>
            ))}
          </select>
          <button className="primary" disabled={!addUserId} onClick={() => void add(Number(addUserId))}>{t("dept.addBtn")}</button>
        </label>
      )}
      {props.canManage && (
        <button className="btn" onClick={props.onArchive}>{t("dept.archive")}</button>
      )}
    </div>
  );
}
