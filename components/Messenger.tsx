"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { Bell, Check, CheckCheck, FileText, LogOut, MoreHorizontal, Paperclip, Pencil, Phone, Plus, Reply, Search, Send, Settings, Smile, Trash2, Users, Video, X } from "lucide-react";

type Msg = {
  id: string; conversation_id: string; sender_id: string; body: string; created_at: string;
  edited_at?: string | null; reply_to?: string | null; deleted_at?: string | null;
  attachment_url?: string | null; attachment_name?: string | null; attachment_type?: string | null;
};
type Peer = { id: string; username: string | null; display_name: string | null };
type Conv = { id: string; title: string | null; is_group: boolean; created_at?: string; last?: Msg | null; peer?: Peer };

const EMOJIS = ["😀", "😂", "😍", "🥹", "😎", "👍", "❤️", "🔥", "🎉", "🙌", "😅", "🤝", "✨", "🚀", "😢", "😡"];
const DELETED_TEXT = "این پیام حذف شد.";

// Characters that would break PostgREST filters or act as LIKE wildcards.
const cleanQuery = (q: string) => q.replace(/[%_,()*\\]/g, " ").trim();
const safeUrl = (u?: string | null) => (u && /^https?:\/\//i.test(u) ? u : undefined);
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
const convTitle = (c: Conv) => (c.is_group ? c.title || "گروه بدون نام" : c.peer?.display_name || c.peer?.username || "گفتگوی خصوصی");
const preview = (m?: Msg | null) => (!m ? "گفتگوی جدید" : m.deleted_at ? DELETED_TEXT : m.attachment_url ? "📎 " + (m.attachment_name || "فایل") : m.body);
const recency = (c: Conv) => Date.parse(c.last?.created_at || c.created_at || "") || 0;
const byRecent = (a: Conv, b: Conv) => recency(b) - recency(a);

export default function Messenger({ userId }: { userId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [active, setActive] = useState<Conv | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  const [typing, setTyping] = useState(false);
  const [onlineCount, setOnlineCount] = useState(0);
  const [peerRead, setPeerRead] = useState<number | null>(null);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [uploading, setUploading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [notifications, setNotifications] = useState(true);
  const [notice, setNotice] = useState("");
  const [profile, setProfile] = useState<any>(null);
  const [userResults, setUserResults] = useState<any[]>([]);
  const [groupResults, setGroupResults] = useState<any[]>([]);
  const [newGroup, setNewGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");

  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastTypingSent = useRef(0);
  // Refs so realtime callbacks always see the latest values.
  const activeRef = useRef<Conv | null>(null); activeRef.current = active;
  const convsRef = useRef<Conv[]>([]); convsRef.current = convs;
  const notificationsRef = useRef(true); notificationsRef.current = notifications;

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  const touchRead = useCallback((cid: string) => { supabase.rpc("mark_read", { cid }).then(() => {}); }, [supabase]);

  const load = useCallback(async (selectId?: string) => {
    const { data: p } = await supabase.from("profiles").select("*").eq("id", userId).single();
    setProfile(p);

    const { data: memberships, error: mErr } = await supabase.from("conversation_members").select("conversation_id").eq("user_id", userId);
    if (mErr) { console.error("membership load failed", mErr); return; }
    const ids = (memberships || []).map((x: any) => x.conversation_id);
    if (!ids.length) { setConvs([]); return; }

    const { data: rows, error: cErr } = await supabase.from("conversations").select("id,title,is_group,created_at").in("id", ids);
    if (cErr) { console.error("conversation load failed", cErr); return; }
    const list = (rows || []) as Conv[];

    // For private chats, find the other person so we can show their name.
    const peers: Record<string, Peer> = {};
    const privateIds = list.filter((c) => !c.is_group).map((c) => c.id);
    if (privateIds.length) {
      const { data: mem } = await supabase.from("conversation_members").select("conversation_id,user_id").in("conversation_id", privateIds).neq("user_id", userId);
      const userIds = Array.from(new Set((mem || []).map((m: any) => m.user_id)));
      if (userIds.length) {
        const { data: profs } = await supabase.from("profiles").select("id,username,display_name").in("id", userIds);
        const map = new Map((profs || []).map((x: any) => [x.id, x as Peer]));
        (mem || []).forEach((m: any) => { const pr = map.get(m.user_id); if (pr) peers[m.conversation_id] = pr; });
      }
    }

    const enriched = await Promise.all(list.map(async (c) => {
      const { data: last } = await supabase.from("messages").select("*").eq("conversation_id", c.id).is("deleted_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
      return { ...c, last: last as Msg | null, peer: peers[c.id] } as Conv;
    }));
    enriched.sort(byRecent);
    setConvs(enriched);
    setActive((prev) => (selectId && enriched.find((c) => c.id === selectId)) || prev || enriched[0] || null);
  }, [supabase, userId]);

  const notify = useCallback((m: Msg) => {
    if (!notificationsRef.current || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const c = convsRef.current.find((x) => x.id === m.conversation_id);
    new Notification(c ? convTitle(c) : "پیام جدید", { body: preview(m) });
  }, []);

  // Initial load, keyboard shortcuts, saved settings, "tab visible again" handling.
  useEffect(() => {
    load();
    const saved = localStorage.getItem("fm-notifications");
    if (saved !== null) setNotifications(saved === "1");
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "Escape") { setShowEmoji(false); setShowHeaderMenu(false); setNotice(""); }
    };
    const onVisible = () => {
      const cur = activeRef.current;
      if (!document.hidden && cur) { touchRead(cur.id); setUnread((u) => ({ ...u, [cur.id]: 0 })); }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("visibilitychange", onVisible); };
  }, [load, touchRead]);

  // Open a conversation: load messages + read state.
  useEffect(() => {
    if (!active) return;
    const c = active;
    setMessages([]); setReply(null); setEditing(null); setText(""); setPeerRead(null);
    setUnread((u) => ({ ...u, [c.id]: 0 }));
    (async () => {
      const { data } = await supabase.from("messages").select("*").eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(300);
      if (activeRef.current?.id !== c.id) return;
      setMessages(((data || []) as Msg[]).reverse());
      const { data: rec } = await supabase.from("message_receipts").select("last_read_at").eq("conversation_id", c.id).neq("user_id", userId);
      const times = (rec || []).map((r: any) => Date.parse(r.last_read_at)).filter((n: number) => !Number.isNaN(n));
      if (activeRef.current?.id === c.id) setPeerRead(times.length ? Math.max(...times) : null);
      touchRead(c.id);
    })();
  }, [active?.id, supabase, userId, touchRead]);

  // One realtime subscription for every conversation the user belongs to (RLS filters rows).
  useEffect(() => {
    const ch = supabase.channel("inbox:" + userId)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
        const m = payload.new as Msg;
        const cur = activeRef.current;
        if (!convsRef.current.some((c) => c.id === m.conversation_id)) load();
        else setConvs((list) => list.map((c) => (c.id === m.conversation_id ? { ...c, last: m } : c)).sort(byRecent));
        if (cur?.id === m.conversation_id) {
          setMessages((x) => (x.some((i) => i.id === m.id) ? x : [...x, m]));
          if (m.sender_id !== userId && !document.hidden) touchRead(cur.id);
        }
        if (m.sender_id !== userId && (cur?.id !== m.conversation_id || document.hidden)) {
          setUnread((u) => ({ ...u, [m.conversation_id]: (u[m.conversation_id] || 0) + 1 }));
          notify(m);
        }
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, (payload) => {
        const m = payload.new as Msg;
        if (activeRef.current?.id === m.conversation_id) setMessages((x) => x.map((i) => (i.id === m.id ? m : i)));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "message_receipts" }, (payload) => {
        const r = payload.new as any;
        if (!r?.user_id || r.user_id === userId || r.conversation_id !== activeRef.current?.id) return;
        const t = Date.parse(r.last_read_at);
        if (!Number.isNaN(t)) setPeerRead((p) => (p === null || t > p ? t : p));
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [supabase, userId, load, touchRead, notify]);

  // Per-conversation channel: typing indicator + presence (online status).
  useEffect(() => {
    if (!active) return;
    const ch = supabase.channel("room:" + active.id, { config: { presence: { key: userId } } });
    ch.on("broadcast", { event: "typing" }, ({ payload }) => {
      if (payload.userId === userId) return;
      setTyping(!!payload.typing);
      clearTimeout(typingTimer.current);
      if (payload.typing) typingTimer.current = setTimeout(() => setTyping(false), 3000);
    })
      .on("presence", { event: "sync" }, () => setOnlineCount(Object.keys(ch.presenceState()).filter((k) => k !== userId).length))
      .subscribe((status) => { if (status === "SUBSCRIBED") ch.track({ online_at: new Date().toISOString() }); });
    channelRef.current = ch;
    return () => { channelRef.current = null; clearTimeout(typingTimer.current); setTyping(false); setOnlineCount(0); supabase.removeChannel(ch); };
  }, [active?.id, supabase, userId]);

  // Debounced search for users and public groups.
  useEffect(() => {
    const q = cleanQuery(query);
    if (q.length < 2) { setUserResults([]); setGroupResults([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      const [{ data: users }, { data: groups }] = await Promise.all([
        supabase.from("profiles").select("id,username,display_name").neq("id", userId).or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).limit(12),
        supabase.from("conversations").select("id,title,is_group,created_at").eq("is_group", true).ilike("title", `%${q}%`).limit(12),
      ]);
      if (cancelled) return;
      const mine = new Set(convsRef.current.map((c) => c.id));
      setUserResults(users || []);
      setGroupResults((groups || []).filter((g: any) => !mine.has(g.id)));
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, userId, supabase]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages.length, active?.id]);

  function sendTyping(v: boolean) { channelRef.current?.send({ type: "broadcast", event: "typing", payload: { userId, typing: v } }); }
  function onText(v: string) {
    setText(v);
    const now = Date.now();
    if (v && now - lastTypingSent.current > 2000) { lastTypingSent.current = now; sendTyping(true); }
    clearTimeout(stopTimer.current);
    stopTimer.current = setTimeout(() => { lastTypingSent.current = 0; sendTyping(false); }, 1200);
  }

  async function send() {
    const body = text.trim();
    if (!active || !body) return;
    if (editing) {
      const { data, error } = await supabase.from("messages").update({ body, edited_at: new Date().toISOString() }).eq("id", editing.id).eq("sender_id", userId).select().single();
      if (error) return alert(error.message);
      if (data) setMessages((x) => x.map((m) => (m.id === data.id ? (data as Msg) : m)));
      setEditing(null);
    } else {
      const { data, error } = await supabase.from("messages").insert({ conversation_id: active.id, sender_id: userId, body, reply_to: reply?.id || null }).select().single();
      if (error) return alert(error.message);
      if (data) setMessages((x) => (x.some((m) => m.id === data.id) ? x : [...x, data as Msg]));
    }
    setText(""); setReply(null); clearTimeout(stopTimer.current); sendTyping(false);
  }

  async function remove(m: Msg) {
    if (!confirm("این پیام حذف شود؟")) return;
    const patch = { deleted_at: new Date().toISOString(), body: "", attachment_url: null, attachment_name: null, attachment_type: null };
    const { error } = await supabase.from("messages").update(patch).eq("id", m.id).eq("sender_id", userId);
    if (error) return alert(error.message);
    setMessages((x) => x.map((i) => (i.id === m.id ? { ...i, ...patch } : i)));
  }

  async function upload(file: File) {
    const conv = active;
    if (!conv) return headerNotice("ابتدا یک گفتگو را انتخاب کنید.");
    setUploading(true);
    try {
      const fd = new FormData(); fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const x = await r.json().catch(() => ({ error: "پاسخ نامعتبر از سرور" }));
      if (!r.ok) return alert(x.error || "آپلود ناموفق");
      const { error } = await supabase.from("messages").insert({ conversation_id: conv.id, sender_id: userId, body: x.name, attachment_url: x.url, attachment_name: x.name, attachment_type: x.type });
      if (error) alert(error.message);
    } catch { alert("آپلود ناموفق بود."); }
    finally { setUploading(false); }
  }

  async function openPrivateChat(target: any) {
    if (!target?.id || target.id === userId) return;
    const { data: conversationId, error } = await supabase.rpc("create_private_conversation", { target_user_id: target.id });
    if (error) return alert("ساخت گفتگوی خصوصی ناموفق بود: " + error.message);
    setQuery(""); setUserResults([]);
    await load(conversationId as string);
  }

  async function joinGroup(group: any) {
    if (!group?.id) return;
    const { error } = await supabase.from("conversation_members").insert({ conversation_id: group.id, user_id: userId, role: "member" });
    if (error && error.code !== "23505") return alert("پیوستن به گروه ناموفق بود: " + error.message);
    setQuery(""); setGroupResults([]);
    await load(group.id);
  }

  async function createGroup() {
    const title = groupTitle.trim();
    if (!title) return;
    const { data: c, error } = await supabase.from("conversations").insert({ title, is_group: true, created_by: userId }).select().single();
    if (error) return alert(error.message);
    const { error: memberError } = await supabase.from("conversation_members").insert({ conversation_id: c.id, user_id: userId, role: "owner" });
    if (memberError) { await supabase.from("conversations").delete().eq("id", c.id); return alert(memberError.message); }
    setGroupTitle(""); setNewGroup(false);
    await load(c.id);
  }

  async function toggleNotifications(value: boolean) {
    setNotifications(value);
    localStorage.setItem("fm-notifications", value ? "1" : "0");
    if (value && typeof Notification !== "undefined" && Notification.permission === "default") await Notification.requestPermission();
  }
  function headerNotice(message: string) { setShowHeaderMenu(false); setNotice(message); window.setTimeout(() => setNotice(""), 2500); }
  async function markReadManually() { if (!active) return; touchRead(active.id); setUnread((u) => ({ ...u, [active.id]: 0 })); headerNotice("گفتگو خوانده‌شده شد."); }
  async function logout() { await supabase.auth.signOut(); location.href = "/"; }

  const q = query.trim().toLocaleLowerCase();
  const filtered = convs.filter((c) => !q || convTitle(c).toLocaleLowerCase().includes(q) || (c.last?.body || "").toLocaleLowerCase().includes(q));
  const showResults = cleanQuery(query).length >= 2;
  const headerStatus = typing ? "در حال نوشتن..." : !active ? "گفتگویی انتخاب نشده" : active.is_group ? (onlineCount ? `${onlineCount} نفر آنلاین` : "گروه") : onlineCount ? "آنلاین" : "آفلاین";

  return <main className="shell"><section className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brand-left"><div className="logo">N</div><div><div className="title">Nova</div><div className="sub">پیام‌رسان واقعی</div></div></div><button className="icon-btn" aria-label="تنظیمات" onClick={() => setShowSettings(true)}><Settings size={17} /></button></div>
      <div className="search"><Search size={16} /><input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جست‌وجوی گفتگو یا کاربر..." /></div>
      <div className="sidebar-actions"><button onClick={() => setNewGroup(true)}><Users size={15} /> گروه جدید</button><button disabled={uploading} onClick={() => fileRef.current?.click()}><Plus size={15} /> {uploading ? "در حال ارسال..." : "فایل"}</button></div>
      <div className="chats">
        {showResults && groupResults.map((g) => <button className="chat user-result" key={"group-" + g.id} onClick={() => joinGroup(g)}>
          <div className="avatar">گ</div><div className="chat-main"><div className="chat-top"><span className="chat-name">{g.title || "گروه بدون نام"}</span></div><div className="preview">پیوستن به گروه</div></div></button>)}
        {showResults && userResults.map((u) => <button className="chat user-result" key={u.id} onClick={() => openPrivateChat(u)}>
          <div className="avatar">@</div><div className="chat-main"><div className="chat-top"><span className="chat-name">@{u.username}</span></div><div className="preview">شروع گفتگوی خصوصی</div></div></button>)}
        {filtered.map((c) => <button className={"chat " + (active?.id === c.id ? "active" : "")} key={c.id} onClick={() => setActive(c)}>
          <div className="avatar">{convTitle(c).slice(0, 1)}{!!unread[c.id] && <span className="unread">{unread[c.id] > 99 ? "99+" : unread[c.id]}</span>}</div>
          <div className="chat-main"><div className="chat-top"><span className="chat-name">{convTitle(c)}</span><span className="time">{c.last ? fmtTime(c.last.created_at) : ""}</span></div><div className="preview">{preview(c.last)}</div></div></button>)}
        {!filtered.length && !showResults && <div className="preview" style={{ padding: 12, textAlign: "center" }}>هنوز گفتگویی ندارید. نام کاربری را جست‌وجو کنید.</div>}
      </div>
      <div className="profile"><div className="avatar">{(profile?.display_name || "ن").slice(0, 1)}</div><div className="chat-main"><div className="chat-name">{profile?.display_name || "کاربر"}</div><div className="preview">{profile?.username ? `@${profile.username}` : "آنلاین"}</div></div><button className="icon-btn" aria-label="خروج" onClick={logout}><LogOut size={16} /></button></div>
    </aside>

    <section className="main">
      <header className="header"><div className="contact"><div className="avatar">{active ? convTitle(active).slice(0, 1) : "؟"}{onlineCount > 0 && <span className="online" />}</div><div><h2>{active ? convTitle(active) : "گفتگو"}</h2><p>{headerStatus}</p></div></div>
        <div className="header-actions">
          <button className="icon-btn" aria-label="تماس صوتی" title="تماس صوتی" onClick={() => headerNotice("تماس صوتی هنوز در این نسخه فعال نشده است.")}><Phone size={17} /></button>
          <button className="icon-btn" aria-label="تماس تصویری" title="تماس تصویری" onClick={() => headerNotice("تماس تصویری هنوز در این نسخه فعال نشده است.")}><Video size={17} /></button>
          <div className="header-menu-wrap"><button className="icon-btn" aria-label="بیشتر" title="بیشتر" onClick={() => setShowHeaderMenu((v) => !v)}><MoreHorizontal size={17} /></button>
            {showHeaderMenu && <div className="header-menu">
              <button onClick={() => { setShowSettings(true); setShowHeaderMenu(false); }}><Settings size={15} /> تنظیمات</button>
              <button onClick={() => { setShowHeaderMenu(false); searchRef.current?.focus(); }}><Search size={15} /> جست‌وجوی گفتگو (Ctrl+K)</button>
              <button onClick={markReadManually}><CheckCheck size={15} /> علامت‌گذاری به‌عنوان خوانده‌شده</button></div>}</div>
        </div></header>

      <div className="messages">
        {!active ? <div className="empty">{convs.length ? "یک گفتگو را انتخاب کنید" : "برای شروع، یک کاربر یا گروه را جست‌وجو کنید"}</div> : messages.map((m) => {
          const mine = m.sender_id === userId;
          const quoted = m.reply_to ? byId.get(m.reply_to) : undefined;
          const seen = peerRead !== null && Date.parse(m.created_at) <= peerRead;
          const href = safeUrl(m.attachment_url);
          return <div className={"msg-row " + (mine ? "me" : "")} key={m.id}><div className="msg">
            {!m.deleted_at && <div className="msg-actions">
              <button aria-label="پاسخ" onClick={() => { setReply(m); setEditing(null); }}><Reply size={12} /></button>
              {mine && <><button aria-label="ویرایش" onClick={() => { setEditing(m); setReply(null); setText(m.body); }}><Pencil size={12} /></button><button aria-label="حذف" onClick={() => remove(m)}><Trash2 size={12} /></button></>}
            </div>}
            {m.reply_to && <div className="reply-preview">↪ {quoted ? preview(quoted).slice(0, 80) : "پیام قدیمی‌تر"}</div>}
            {m.deleted_at ? <div style={{ opacity: 0.6, fontStyle: "italic" }}>{DELETED_TEXT}</div>
              : href ? <a href={href} target="_blank" rel="noreferrer noopener" className="attachment">{m.attachment_type?.startsWith("image/") ? <img src={href} alt={m.attachment_name || "image"} /> : <><FileText size={20} />{m.attachment_name}</>}</a>
              : <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.body}</div>}
            <div className="msg-meta"><span>{fmtTime(m.created_at)}</span>{m.edited_at && !m.deleted_at && <span>ویرایش‌شده</span>}{mine && (seen ? <CheckCheck size={12} /> : <Check size={12} />)}</div>
          </div></div>;
        })}
        <div ref={endRef} />
      </div>

      <div className="composer">
        {reply && <div className="composer-context"><Reply size={14} /> پاسخ به: {preview(reply).slice(0, 50)} <button aria-label="لغو پاسخ" onClick={() => setReply(null)}><X size={14} /></button></div>}
        {editing && <div className="composer-context"><Pencil size={14} /> ویرایش پیام <button aria-label="لغو ویرایش" onClick={() => { setEditing(null); setText(""); }}><X size={14} /></button></div>}
        <div className="composer-box">
          <button className="icon-btn" aria-label="پیوست" disabled={!active || uploading} onClick={() => fileRef.current?.click()}><Paperclip size={16} /></button>
          <textarea value={text} disabled={!active} onChange={(e) => onText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} placeholder={active ? "پیامتان را بنویسید..." : "ابتدا یک گفتگو را انتخاب کنید"} />
          <button className="icon-btn" aria-label="ایموجی" onClick={() => setShowEmoji(!showEmoji)}><Smile size={16} /></button>
          {showEmoji && <div className="emoji-picker">{EMOJIS.map((e) => <button key={e} onClick={() => { setText((x) => x + e); setShowEmoji(false); }}>{e}</button>)}</div>}
        </div>
        <button className="send" aria-label="ارسال" disabled={!active} onClick={send}><Send size={19} /></button>
        <input ref={fileRef} hidden type="file" accept="image/*,.pdf,.zip,.doc,.docx,.txt" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
      </div>
    </section>

    {notice && <div className="toast">{notice}</div>}
    {showSettings && <div className="modal-backdrop" onClick={() => setShowSettings(false)}><div className="modal" onClick={(e) => e.stopPropagation()}><button className="close" aria-label="بستن" onClick={() => setShowSettings(false)}><X /></button><h2>تنظیمات</h2>
      <div className="setting-row"><Bell /> اعلان‌ها <input type="checkbox" checked={notifications} onChange={(e) => toggleNotifications(e.target.checked)} /></div>
      <div className="setting-row"><Users /> پروفایل عمومی <span>{profile?.display_name || "کاربر"}</span></div>
      <button className="primary" onClick={logout}>خروج از حساب</button></div></div>}
    {newGroup && <div className="modal-backdrop"><div className="modal"><button className="close" aria-label="بستن" onClick={() => setNewGroup(false)}><X /></button><h2>ساخت گروه</h2>
      <input className="modal-input" value={groupTitle} onChange={(e) => setGroupTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") createGroup(); }} placeholder="نام گروه" autoFocus />
      <button className="primary" onClick={createGroup}>ساخت گروه</button></div></div>}
  </section></main>;
}
