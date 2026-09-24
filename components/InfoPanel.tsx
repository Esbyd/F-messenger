"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Camera, X } from "lucide-react";
import { Avatar, cleanQuery, convAvatar, convTitle, uploadFile, type Conv, type Peer } from "./shared";

type Role = "owner" | "admin" | "member";
type Member = { user_id: string; role: Role; profile?: Peer };
const ROLE_LABEL: Record<Role, string> = { owner: "مالک", admin: "مدیر", member: "عضو" };
const RANK: Record<Role, number> = { owner: 0, admin: 1, member: 2 };

type Props = {
  supabase: SupabaseClient; userId: string; conv: Conv; onlineIds: string[];
  onClose: () => void; onChanged: () => void; onLeft: () => void;
};

export default function InfoPanel({ supabase, userId, conv, onlineIds, onClose, onChanged, onLeft }: Props) {
  const [members, setMembers] = useState<Member[]>([]);
  const [title, setTitle] = useState(conv.title || "");
  const [avatar, setAvatar] = useState<string | null>(conv.avatar_url || null);
  const [adminsOnly, setAdminsOnly] = useState(!!conv.admins_only);
  const [addQuery, setAddQuery] = useState("");
  const [addResults, setAddResults] = useState<Peer[]>([]);
  const [msg, setMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const loadMembers = useCallback(async () => {
    const { data: mem } = await supabase.from("conversation_members").select("user_id,role").eq("conversation_id", conv.id);
    const ids = (mem || []).map((m: any) => m.user_id);
    const { data: profs } = ids.length ? await supabase.from("profiles").select("id,username,display_name,avatar_url").in("id", ids) : { data: [] as any[] };
    const map = new Map((profs || []).map((p: any) => [p.id, p as Peer]));
    setMembers((mem || []).map((m: any) => ({ user_id: m.user_id, role: m.role as Role, profile: map.get(m.user_id) })).sort((a: Member, b: Member) => RANK[a.role] - RANK[b.role]));
  }, [supabase, conv.id]);

  useEffect(() => { if (conv.is_group) loadMembers(); }, [conv.is_group, loadMembers]);

  const myRole = members.find((m) => m.user_id === userId)?.role;
  const isOwner = myRole === "owner";
  const isAdmin = isOwner || myRole === "admin";

  // Invite link (admins only; the code is readable only by admins).
  const [invite, setInvite] = useState<string | null>(null);
  useEffect(() => {
    if (!isAdmin || !conv.is_group) return;
    supabase.from("group_invites").select("code").eq("conversation_id", conv.id).maybeSingle().then(({ data }) => setInvite(data?.code ?? null));
  }, [isAdmin, conv.id, conv.is_group, supabase]);
  async function makeInvite() {
    const { data, error } = await supabase.rpc("create_invite", { cid: conv.id });
    if (error) return setMsg(error.message);
    setInvite(data as string);
  }
  async function revokeInvite() {
    const { error } = await supabase.rpc("revoke_invite", { cid: conv.id });
    if (error) return setMsg(error.message);
    setInvite(null);
  }

  // Search users to add (admins only).
  useEffect(() => {
    const q = cleanQuery(addQuery);
    if (!isAdmin || q.length < 2) { setAddResults([]); return; }
    let off = false;
    const t = setTimeout(async () => {
      const { data } = await supabase.from("profiles").select("id,username,display_name,avatar_url").or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).limit(8);
      if (!off) { const inGroup = new Set(members.map((m) => m.user_id)); setAddResults(((data || []) as Peer[]).filter((p) => !inGroup.has(p.id))); }
    }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [addQuery, isAdmin, members, supabase]);

  async function act(fn: string, args: Record<string, unknown>, after?: () => void) {
    setMsg("");
    const { error } = await supabase.rpc(fn, args);
    if (error) return setMsg(error.message);
    await loadMembers(); onChanged(); after?.();
  }

  async function pickAvatar(f: File) {
    if (!f.type.startsWith("image/")) return setMsg("فقط فایل تصویر مجاز است.");
    try { setAvatar((await uploadFile(f)).url); } catch (e: any) { setMsg(e.message); }
  }

  const online = new Set(onlineIds);

  // ---- Private chat: simple profile card ----
  if (!conv.is_group) {
    const p = conv.peer;
    return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}>
      <button className="close" aria-label="بستن" onClick={onClose}><X /></button>
      <div style={{ display: "grid", placeItems: "center", gap: 6, textAlign: "center" }}>
        <Avatar url={convAvatar(conv)} label={convTitle(conv)} />
        <h2 style={{ margin: 0 }}>{convTitle(conv)}</h2>
        {p?.username && <div className="preview" dir="ltr">@{p.username}</div>}
        <div style={{ fontSize: 13, marginTop: 8 }}>{p?.bio || "بیوگرافی ثبت نشده است."}</div>
      </div>
    </div></div>;
  }

  // ---- Group ----
  return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}>
    <button className="close" aria-label="بستن" onClick={onClose}><X /></button>
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <Avatar url={avatar} label={title || "گ"} />
      <div><h2 style={{ margin: 0 }}>{conv.title || "گروه"}</h2><div className="preview">{members.length} عضو</div></div>
    </div>

    {isAdmin && <>
      <label className="field-label">نام گروه</label>
      <input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
      <div style={{ display: "flex", gap: 8 }}>
        <button className="mini-btn" onClick={() => fileRef.current?.click()}><Camera size={13} /> عکس گروه</button>
        {avatar && <button className="mini-btn" onClick={() => setAvatar(null)}>حذف عکس</button>}
        <input ref={fileRef} hidden type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickAvatar(f); }} />
      </div>
      <div className="setting-row">فقط مدیران بتوانند پیام بفرستند <input type="checkbox" checked={adminsOnly} onChange={(e) => setAdminsOnly(e.target.checked)} /></div>
      <button className="primary" onClick={() => act("update_group", { cid: conv.id, new_title: title, new_avatar: avatar, new_admins_only: adminsOnly })}>ذخیره‌ی تنظیمات گروه</button>

      <label className="field-label">افزودن عضو</label>
      <input value={addQuery} placeholder="نام کاربری را جست‌وجو کنید" onChange={(e) => setAddQuery(e.target.value)} />
      {addResults.map((p) => <button key={p.id} className="chat" style={{ width: "100%" }} onClick={() => { setAddQuery(""); act("add_group_member", { cid: conv.id, uid: p.id }); }}>
        <Avatar url={p.avatar_url} label={p.display_name || p.username || "؟"} /><div className="chat-main"><div className="chat-name">{p.display_name || p.username}</div><div className="preview">@{p.username} — افزودن</div></div></button>)}
    </>}

    {isAdmin && <>
      <label className="field-label">لینک دعوت</label>
      {invite ? <>
        <input readOnly dir="ltr" value={`${location.origin}/?join=${invite}`} onFocus={(e) => e.currentTarget.select()} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="mini-btn" onClick={() => navigator.clipboard?.writeText(`${location.origin}/?join=${invite}`).then(() => setMsg("لینک کپی شد."))}>کپی لینک</button>
          <button className="mini-btn" onClick={makeInvite}>ساخت لینک جدید</button>
          <button className="mini-btn" onClick={revokeInvite}>لغو لینک</button>
        </div></> : <button className="mini-btn" onClick={makeInvite}>ساخت لینک دعوت</button>}
    </>}

    <label className="field-label">اعضا</label>
    {members.map((m) => {
      const name = m.profile?.display_name || m.profile?.username || "کاربر";
      const canRemove = isAdmin && m.role !== "owner" && m.user_id !== userId && (isOwner || m.role === "member");
      return <div className="member" key={m.user_id}>
        <Avatar url={m.profile?.avatar_url} label={name}>{online.has(m.user_id) && <span className="online" />}</Avatar>
        <div className="member-name"><div className="chat-name">{name}{m.user_id === userId ? " (شما)" : ""}</div><div className="preview" dir="ltr">@{m.profile?.username}</div></div>
        <span className="role">{ROLE_LABEL[m.role]}</span>
        {isOwner && m.role !== "owner" && <button className="mini-btn" onClick={() => act("set_member_role", { cid: conv.id, uid: m.user_id, new_role: m.role === "admin" ? "member" : "admin" })}>{m.role === "admin" ? "عزل مدیر" : "مدیر کن"}</button>}
        {canRemove && <button className="mini-btn" onClick={() => confirm(`«${name}» از گروه حذف شود؟`) && act("remove_group_member", { cid: conv.id, uid: m.user_id })}>حذف</button>}
      </div>;
    })}

    {msg && <div className="auth-status">{msg}</div>}
    <button className="primary" onClick={() => confirm("از گروه خارج می‌شوید؟") && act("leave_group", { cid: conv.id }, () => { onClose(); onLeft(); })}>خروج از گروه</button>
    {isOwner && <button className="primary danger" onClick={() => confirm("گروه برای همه حذف می‌شود. مطمئنید؟") && act("delete_group", { cid: conv.id }, () => { onClose(); onLeft(); })}>حذف گروه</button>}
  </div></div>;
}
