import type { ReactNode } from "react";

export type Msg = {
  id: string; conversation_id: string; sender_id: string; body: string; created_at: string;
  edited_at?: string | null; reply_to?: string | null; deleted_at?: string | null;
  attachment_url?: string | null; attachment_name?: string | null; attachment_type?: string | null; attachment_size?: number | null;
  forwarded_from?: string | null;
};
export type Reaction = { message_id: string; conversation_id: string; user_id: string; emoji: string };
export type Peer = { id: string; username: string | null; display_name: string | null; avatar_url?: string | null; bio?: string | null };
export type Conv = {
  id: string; title: string | null; is_group: boolean; created_at?: string;
  avatar_url?: string | null; admins_only?: boolean; pinned_message_id?: string | null; last?: Msg | null; peer?: Peer;
};

export const DELETED_TEXT = "این پیام حذف شد.";

// Characters that would break PostgREST filters or act as LIKE wildcards.
export const cleanQuery = (q: string) => q.replace(/[%_,()*\\]/g, " ").trim();
export const safeUrl = (u?: string | null) => (u && /^https?:\/\//i.test(u) ? u : undefined);
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" });
export const fmtSize = (n?: number | null) => (!n ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB");
export const convTitle = (c: Conv) => (c.is_group ? c.title || "گروه بدون نام" : c.peer?.display_name || c.peer?.username || "گفتگوی خصوصی");
export const convAvatar = (c: Conv) => (c.is_group ? c.avatar_url : c.peer?.avatar_url);
export const preview = (m?: Msg | null) => (!m ? "گفتگوی جدید" : m.deleted_at ? DELETED_TEXT : m.attachment_url ? "📎 " + (m.attachment_name || "فایل") : m.body);
const recency = (c: Conv) => Date.parse(c.last?.created_at || c.created_at || "") || 0;
export const byRecent = (a: Conv, b: Conv) => recency(b) - recency(a);
export const friendlyError = (e: { message: string }) =>
  e.message.includes("rate_limit") ? "پیام‌ها خیلی سریع ارسال می‌شوند؛ چند ثانیه صبر کنید." : e.message;

export function Avatar({ url, label, children }: { url?: string | null; label: string; children?: ReactNode }) {
  const u = safeUrl(url);
  return <div className="avatar">{u ? <img src={u} alt="" /> : label.slice(0, 1) || "؟"}{children}</div>;
}

// Makes http(s) links clickable and highlights @mentions (yours stands out more).
export function Linkified({ text, me }: { text: string; me?: string | null }) {
  const parts = text.split(/(https?:\/\/[^\s<>"']+|@[a-z0-9_.-]{3,24})/gi);
  return <>{parts.map((p, i) => {
    if (!(i % 2)) return p;
    if (p.startsWith("@")) {
      const mine = !!me && p.slice(1).toLowerCase() === me.toLowerCase();
      return <span key={i} style={{ fontWeight: 700, borderRadius: 4, padding: mine ? "0 3px" : 0, background: mine ? "rgba(255,209,102,.35)" : "transparent" }}>{p}</span>;
    }
    return <a key={i} href={p} target="_blank" rel="noreferrer noopener" style={{ color: "#cfc6ff", textDecoration: "underline" }}>{p}</a>;
  })}</>;
}

export async function uploadFile(file: File) {
  const fd = new FormData(); fd.append("file", file);
  const r = await fetch("/api/upload", { method: "POST", body: fd });
  const x = await r.json().catch(() => ({ error: "پاسخ نامعتبر از سرور" }));
  if (!r.ok) throw new Error(x.error || "آپلود ناموفق");
  return x as { url: string; name: string; type: string; size: number };
}
