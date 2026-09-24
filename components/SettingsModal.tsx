"use client";
import { useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Bell, Camera, X } from "lucide-react";
import { Avatar, uploadFile } from "./shared";

type Props = {
  supabase: SupabaseClient; userId: string; profile: any;
  notifications: boolean; onToggleNotifications: (v: boolean) => void;
  fontScale: number; onFontScale: (v: number) => void;
  theme: "dark" | "light" | "system"; onTheme: (t: "dark" | "light" | "system") => void;
  onSaved: () => void; onClose: () => void; onLogout: () => void;
};

export default function SettingsModal({ supabase, userId, profile, notifications, onToggleNotifications, fontScale, onFontScale, theme, onTheme, onSaved, onClose, onLogout }: Props) {
  const [displayName, setDisplayName] = useState<string>(profile?.display_name || "");
  const [username, setUsername] = useState<string>(profile?.username || "");
  const [bio, setBio] = useState<string>(profile?.bio || "");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile?.avatar_url || null);
  const [showOnline, setShowOnline] = useState<boolean>(profile?.show_online !== false);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function pickAvatar(f: File) {
    if (!f.type.startsWith("image/")) return setMsg("فقط فایل تصویر مجاز است.");
    setBusy(true);
    try { setAvatarUrl((await uploadFile(f)).url); } catch (e: any) { setMsg(e.message); }
    setBusy(false);
  }

  async function saveProfile() {
    const u = username.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,24}$/.test(u)) return setMsg("نام کاربری باید ۳ تا ۲۴ کاراکتر و فقط شامل a-z، ۰-۹، _ ، . و - باشد.");
    setBusy(true); setMsg("");
    const { error } = await supabase.from("profiles").update({
      display_name: displayName.trim() || u, username: u, bio: bio.trim().slice(0, 200), avatar_url: avatarUrl, show_online: showOnline,
    }).eq("id", userId);
    setBusy(false);
    if (error) return setMsg(error.code === "23505" ? "این نام کاربری قبلاً انتخاب شده است." : error.message);
    setMsg("ذخیره شد."); onSaved();
  }

  async function changePassword() {
    if (password.length < 6) return setMsg("رمز عبور باید حداقل ۶ کاراکتر باشد.");
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return setMsg(error.message);
    setPassword(""); setMsg("رمز عبور تغییر کرد.");
  }

  async function signOutOthers() {
    const { error } = await supabase.auth.signOut({ scope: "others" });
    setMsg(error ? error.message : "از همه‌ی دستگاه‌های دیگر خارج شدید.");
  }

  async function deleteAccount() {
    if (window.prompt("این کار غیرقابل بازگشت است و همه‌ی پیام‌های شما حذف می‌شود.\nبرای تأیید کلمه‌ی «حذف» را بنویسید.") !== "حذف") return;
    const { error } = await supabase.rpc("delete_account");
    if (error) return setMsg(error.message);
    await supabase.auth.signOut(); location.href = "/";
  }

  return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}>
    <button className="close" aria-label="بستن" onClick={onClose}><X /></button>
    <h2>تنظیمات</h2>

    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <Avatar url={avatarUrl} label={displayName || username || "ن"} />
      <button className="mini-btn" disabled={busy} onClick={() => fileRef.current?.click()}><Camera size={13} /> تغییر عکس</button>
      {avatarUrl && <button className="mini-btn" onClick={() => setAvatarUrl(null)}>حذف عکس</button>}
      <input ref={fileRef} hidden type="file" accept="image/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickAvatar(f); }} />
    </div>
    <label className="field-label">نام نمایشی</label>
    <input value={displayName} maxLength={40} onChange={(e) => setDisplayName(e.target.value)} />
    <label className="field-label">نام کاربری</label>
    <input value={username} dir="ltr" autoCapitalize="none" onChange={(e) => setUsername(e.target.value)} />
    <label className="field-label">بیو</label>
    <input value={bio} maxLength={200} onChange={(e) => setBio(e.target.value)} />
    <div className="setting-row">نمایش وضعیت آنلاین و آخرین بازدید <input type="checkbox" checked={showOnline} onChange={(e) => setShowOnline(e.target.checked)} /></div>
    <button className="primary" disabled={busy} onClick={saveProfile}>ذخیره‌ی پروفایل</button>

    <div className="setting-row" style={{ marginTop: 14 }}><Bell /> اعلان‌های مرورگر <input type="checkbox" checked={notifications} onChange={(e) => onToggleNotifications(e.target.checked)} /></div>
    <label className="field-label">اندازه‌ی متن پیام‌ها</label>
    <div className="seg">{[[0.9, "کوچک"], [1, "متوسط"], [1.15, "بزرگ"]].map(([v, l]) => <button key={String(v)} className={fontScale === v ? "on" : ""} onClick={() => onFontScale(v as number)}>{l}</button>)}</div>

    <label className="field-label">پوسته</label>
    <div className="seg">{([["dark", "تیره"], ["light", "روشن"], ["system", "سیستم"]] as const).map(([v, l]) => <button key={v} className={theme === v ? "on" : ""} onClick={() => onTheme(v)}>{l}</button>)}</div>

    <label className="field-label">تغییر رمز عبور</label>
    <input type="password" value={password} placeholder="رمز جدید" onChange={(e) => setPassword(e.target.value)} />
    <button className="mini-btn" onClick={changePassword}>تغییر رمز</button>
    <button className="mini-btn" style={{ marginTop: 10 }} onClick={signOutOthers}>خروج از سایر دستگاه‌ها</button>

    {msg && <div className="auth-status">{msg}</div>}
    <button className="primary" onClick={onLogout}>خروج از حساب</button>
    <button className="primary danger" onClick={deleteAccount}>حذف حساب</button>
  </div></div>;
}
