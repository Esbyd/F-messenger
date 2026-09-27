"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { ArrowRight, BellOff, Check, CheckCheck, ChevronDown, ChevronUp, Copy, FileText, Forward, LogOut, Mic, MoreHorizontal, Paperclip, Pencil, Phone, Pin, PinOff, Plus, Reply, Search, Send, Settings, Smile, SmilePlus, Trash2, Users, Video, X } from "lucide-react";
import { Avatar, DELETED_TEXT, Linkified, byRecent, cleanQuery, convAvatar, convTitle, fmtDateTime, fmtSize, fmtTime, friendlyError, preview, safeUrl, uploadFile, type Conv, type Msg, type Peer, type Reaction } from "./shared";
import SettingsModal from "./SettingsModal";
import InfoPanel from "./InfoPanel";
import { CallOverlay, useCallManager } from "./CallModal";

const REACTS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const EMOJIS = ["😀", "😂", "😍", "🥹", "😎", "👍", "❤️", "🔥", "🎉", "🙌", "😅", "🤝", "✨", "🚀", "😢", "😡"];

export default function Messenger({ userId }: { userId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [active, setActive] = useState<Conv | null>(null);
  const [view, setView] = useState<"list" | "chat">("list"); // mobile: which screen is visible
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  const [typing, setTyping] = useState(false);
  const [onlineIds, setOnlineIds] = useState<string[]>([]);
  const [peerSeen, setPeerSeen] = useState<string | null>(null);
  const [peerRead, setPeerRead] = useState<number | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({});
  const [uploading, setUploading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [notifications, setNotifications] = useState(true);
  const [fontScale, setFontScale] = useState(1);
  const [notice, setNotice] = useState("");
  const [profile, setProfile] = useState<any>(null);
  const call = useCallManager(supabase, userId, profile?.display_name || profile?.username || "کاربر", profile?.avatar_url || null);
  const [userResults, setUserResults] = useState<any[]>([]);
  const [groupResults, setGroupResults] = useState<any[]>([]);
  const [newGroup, setNewGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");
  const [chatSearch, setChatSearch] = useState<string | null>(null); // null = closed
  const [hit, setHit] = useState(0);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [reactFor, setReactFor] = useState<string | null>(null);
  const [fwd, setFwd] = useState<Msg | null>(null);
  const [pinnedFetched, setPinnedFetched] = useState<Msg | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [theme, setTheme] = useState<"dark" | "light" | "system">("dark");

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
  const mutedRef = useRef<Record<string, boolean>>({}); mutedRef.current = muted;
  const profileRef = useRef<any>(null); profileRef.current = profile;
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelRec = useRef(false);
  const recTick = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const showOnline = profile?.show_online !== false;
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const matches = useMemo(() => {
    const q = (chatSearch || "").trim().toLocaleLowerCase();
    if (!q) return [] as string[];
    return messages.filter((m) => !m.deleted_at && ((m.body || "") + " " + (m.attachment_name || "")).toLocaleLowerCase().includes(q)).map((m) => m.id);
  }, [messages, chatSearch]);
  const canPost = !!active && (!(active.is_group && active.admins_only) || myRole === "owner" || myRole === "admin");

  const canPin = !!active && (!active.is_group || myRole === "owner" || myRole === "admin");
  const pinnedId = active?.pinned_message_id || null;
  const pinned = pinnedId ? byId.get(pinnedId) || (pinnedFetched?.id === pinnedId ? pinnedFetched : undefined) : undefined;
  const rxByMsg = useMemo(() => {
    const map = new Map<string, Map<string, { count: number; mine: boolean }>>();
    for (const r of reactions) {
      const per = map.get(r.message_id) || new Map<string, { count: number; mine: boolean }>();
      const cur = per.get(r.emoji) || { count: 0, mine: false };
      per.set(r.emoji, { count: cur.count + 1, mine: cur.mine || r.user_id === userId });
      map.set(r.message_id, per);
    }
    return map;
  }, [reactions, userId]);

  const touchRead = useCallback((cid: string) => { supabase.rpc("mark_read", { cid }).then(() => {}); }, [supabase]);

  const load = useCallback(async (selectId?: string) => {
    const { data: p } = await supabase.from("profiles").select("*").eq("id", userId).single();
    setProfile(p);

    const { data: memberships, error: mErr } = await supabase.from("conversation_members").select("conversation_id").eq("user_id", userId);
    if (mErr) { console.error("membership load failed", mErr); return; }
    const ids = (memberships || []).map((x: any) => x.conversation_id);
    if (!ids.length) { setConvs([]); setActive(null); return; }

    const { data: rows, error: cErr } = await supabase.from("conversations").select("id,title,is_group,created_at,avatar_url,admins_only,pinned_message_id").in("id", ids);
    if (cErr) { console.error("conversation load failed", cErr); return; }
    const list = (rows || []) as Conv[];

    // For private chats, find the other person so we can show their name/photo.
    const peers: Record<string, Peer> = {};
    const privateIds = list.filter((c) => !c.is_group).map((c) => c.id);
    if (privateIds.length) {
      const { data: mem } = await supabase.from("conversation_members").select("conversation_id,user_id").in("conversation_id", privateIds).neq("user_id", userId);
      const userIds = Array.from(new Set((mem || []).map((m: any) => m.user_id)));
      if (userIds.length) {
        const { data: profs } = await supabase.from("profiles").select("id,username,display_name,avatar_url,bio").in("id", userIds);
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
    setActive((prev) => (selectId ? enriched.find((c) => c.id === selectId) : undefined) || (prev ? enriched.find((c) => c.id === prev.id) : undefined) || enriched[0] || null);
  }, [supabase, userId]);

  const notify = useCallback((m: Msg) => {
    const u = profileRef.current?.username as string | undefined;
    const mention = !!u && (m.body || "").toLowerCase().includes("@" + u.toLowerCase());
    if (!notificationsRef.current || (mutedRef.current[m.conversation_id] && !mention)) return; // mentions break through mute
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const c = convsRef.current.find((x) => x.id === m.conversation_id);
    const title = (mention ? "منشن در " : "") + (c ? convTitle(c) : "پیام جدید");
    const opts = { body: preview(m), tag: m.conversation_id };
    // Android Chrome only supports notifications through a service worker.
    if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then((r) => r.showNotification(title, opts)).catch(() => new Notification(title, opts));
    else new Notification(title, opts);
  }, []);

  // Initial load, saved settings, keyboard shortcuts, "tab visible again" handling.
  useEffect(() => {
    const joinCode = localStorage.getItem("fm-join");
    if (joinCode) {
      localStorage.removeItem("fm-join"); history.replaceState(null, "", location.pathname);
      supabase.rpc("join_by_invite", { invite_code: joinCode }).then(({ data, error }) => {
        if (error) { load(); return headerNotice("لینک دعوت معتبر نیست."); }
        setView("chat"); load(data as string); headerNotice("به گروه پیوستید.");
      });
    } else load();
    const th = localStorage.getItem("fm-theme");
    if (th === "light" || th === "dark" || th === "system") setTheme(th);
    const saved = localStorage.getItem("fm-notifications");
    if (saved !== null) setNotifications(saved === "1");
    const fs = parseFloat(localStorage.getItem("fm-fontscale") || "1");
    if (fs > 0.5 && fs < 2) setFontScale(fs);
    try { setMuted(JSON.parse(localStorage.getItem("fm-muted") || "{}")); } catch { /* ignore */ }
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setView("list"); searchRef.current?.focus(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && activeRef.current) { e.preventDefault(); setChatSearch((v) => v ?? ""); }
      if (e.key === "Escape") { setShowEmoji(false); setShowHeaderMenu(false); setNotice(""); setChatSearch(null); }
    };
    const onVisible = () => {
      const cur = activeRef.current;
      if (!document.hidden && cur) { touchRead(cur.id); setUnread((u) => ({ ...u, [cur.id]: 0 })); }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("visibilitychange", onVisible); };
  }, [load, touchRead, supabase]);

  useEffect(() => { document.documentElement.style.setProperty("--fs", String(fontScale)); }, [fontScale]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => { document.documentElement.dataset.theme = theme === "system" ? (mq.matches ? "light" : "dark") : theme; };
    apply();
    if (theme !== "system") return;
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  // Stop a running voice recording if the component unmounts; cap recordings at 5 minutes.
  useEffect(() => () => { cancelRec.current = true; try { recRef.current?.stop(); } catch { /* ignore */ } clearInterval(recTick.current); }, []);
  useEffect(() => { if (recSec >= 300) stopRec(); }, [recSec]);

  // Fetch the pinned message if it is older than the 300 loaded messages.
  useEffect(() => {
    if (!pinnedId || byId.has(pinnedId)) return;
    let off = false;
    supabase.from("messages").select("*").eq("id", pinnedId).maybeSingle().then(({ data }) => { if (!off && data) setPinnedFetched(data as Msg); });
    return () => { off = true; };
  }, [pinnedId, byId, supabase]);

  // "Last seen" heartbeat (only when the user allows showing their status).
  useEffect(() => {
    if (!showOnline) return;
    const beat = () => { supabase.from("profiles").update({ last_seen_at: new Date().toISOString() }).eq("id", userId).then(() => {}); };
    beat();
    const t = setInterval(beat, 60000);
    return () => clearInterval(t);
  }, [showOnline, supabase, userId]);

  // Open a conversation: load messages + read state.
  useEffect(() => {
    if (!active) return;
    const c = active;
    setMessages([]); setReply(null); setEditing(null); setText(""); setPeerRead(null); setChatSearch(null); setShowInfo(false); setReactions([]); setReactFor(null);
    setUnread((u) => ({ ...u, [c.id]: 0 }));
    (async () => {
      const { data } = await supabase.from("messages").select("*").eq("conversation_id", c.id).order("created_at", { ascending: false }).limit(300);
      if (activeRef.current?.id !== c.id) return;
      setMessages(((data || []) as Msg[]).reverse());
      const { data: rx } = await supabase.from("message_reactions").select("*").eq("conversation_id", c.id);
      if (activeRef.current?.id === c.id) setReactions((rx || []) as Reaction[]);
      const { data: rec } = await supabase.from("message_receipts").select("last_read_at").eq("conversation_id", c.id).neq("user_id", userId);
      const times = (rec || []).map((r: any) => Date.parse(r.last_read_at)).filter((n: number) => !Number.isNaN(n));
      if (activeRef.current?.id === c.id) setPeerRead(times.length ? Math.max(...times) : null);
      touchRead(c.id);
    })();
  }, [active?.id, supabase, userId, touchRead]);

  // My role in the active group (controls "admins only" posting).
  useEffect(() => {
    if (!active?.is_group) { setMyRole(null); return; }
    let off = false;
    supabase.from("conversation_members").select("role").eq("conversation_id", active.id).eq("user_id", userId).maybeSingle()
      .then(({ data }) => { if (!off) setMyRole(data?.role ?? null); });
    return () => { off = true; };
  }, [active?.id, active?.is_group, active?.admins_only, supabase, userId]);

  // Peer's "last seen" for private chats.
  useEffect(() => {
    setPeerSeen(null);
    const p = active?.peer;
    if (!active || active.is_group || !p) return;
    let off = false;
    supabase.from("profiles").select("last_seen_at,show_online").eq("id", p.id).maybeSingle()
      .then(({ data }) => { if (!off && data && data.show_online !== false) setPeerSeen(data.last_seen_at); });
    return () => { off = true; };
  }, [active?.id, active?.peer?.id, active?.is_group, supabase]);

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
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "message_reactions" }, (payload) => {
        const r = payload.new as Reaction;
        if (r.conversation_id !== activeRef.current?.id) return;
        setReactions((x) => (x.some((i) => i.message_id === r.message_id && i.user_id === r.user_id && i.emoji === r.emoji) ? x : [...x, r]));
      })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "message_reactions" }, (payload) => {
        const r = payload.old as Partial<Reaction>;
        setReactions((x) => x.filter((i) => !(i.message_id === r.message_id && i.user_id === r.user_id && i.emoji === r.emoji)));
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
      .on("presence", { event: "sync" }, () => setOnlineIds(Object.keys(ch.presenceState()).filter((k) => k !== userId)))
      .subscribe((status) => { if (status === "SUBSCRIBED" && showOnline) ch.track({ online_at: new Date().toISOString() }); });
    channelRef.current = ch;
    return () => { channelRef.current = null; clearTimeout(typingTimer.current); setTyping(false); setOnlineIds([]); supabase.removeChannel(ch); };
  }, [active?.id, showOnline, supabase, userId]);

  // Debounced search for users and public groups.
  useEffect(() => {
    const q = cleanQuery(query);
    if (q.length < 2) { setUserResults([]); setGroupResults([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      const [{ data: users }, { data: groups }] = await Promise.all([
        supabase.from("profiles").select("id,username,display_name,avatar_url").neq("id", userId).or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).limit(12),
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
  useEffect(() => { setHit(0); }, [chatSearch]);
  useEffect(() => { const id = matches[hit]; if (id) document.getElementById("msg-" + id)?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [hit, matches]);

  function openConv(c: Conv) { setActive(c); setView("chat"); }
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
    if (!active || !body || !canPost) return;
    if (editing) {
      const { data, error } = await supabase.from("messages").update({ body, edited_at: new Date().toISOString() }).eq("id", editing.id).eq("sender_id", userId).select().single();
      if (error) return alert(friendlyError(error));
      if (data) setMessages((x) => x.map((m) => (m.id === data.id ? (data as Msg) : m)));
      setEditing(null);
    } else {
      const { data, error } = await supabase.from("messages").insert({ conversation_id: active.id, sender_id: userId, body, reply_to: reply?.id || null }).select().single();
      if (error) return alert(friendlyError(error));
      if (data) setMessages((x) => (x.some((m) => m.id === data.id) ? x : [...x, data as Msg]));
    }
    setText(""); setReply(null); clearTimeout(stopTimer.current); sendTyping(false);
  }

  async function remove(m: Msg) {
    if (!confirm("این پیام حذف شود؟")) return;
    const patch = { deleted_at: new Date().toISOString(), body: "", attachment_url: null, attachment_name: null, attachment_type: null, attachment_size: null };
    const { error } = await supabase.from("messages").update(patch).eq("id", m.id).eq("sender_id", userId);
    if (error) return alert(error.message);
    setMessages((x) => x.map((i) => (i.id === m.id ? { ...i, ...patch } : i)));
  }

  async function upload(file: File) {
    const conv = active;
    if (!conv || !canPost) return headerNotice("ابتدا یک گفتگو را انتخاب کنید.");
    setUploading(true);
    try {
      const x = await uploadFile(file);
      const { error } = await supabase.from("messages").insert({ conversation_id: conv.id, sender_id: userId, body: x.name, attachment_url: x.url, attachment_name: x.name, attachment_type: x.type, attachment_size: x.size });
      if (error) alert(friendlyError(error));
    } catch (e: any) { alert(e.message || "آپلود ناموفق بود."); }
    finally { setUploading(false); }
  }

  async function openPrivateChat(target: any) {
    if (!target?.id || target.id === userId) return;
    const { data: conversationId, error } = await supabase.rpc("create_private_conversation", { target_user_id: target.id });
    if (error) return alert("ساخت گفتگوی خصوصی ناموفق بود: " + error.message);
    setQuery(""); setUserResults([]); setView("chat");
    await load(conversationId as string);
  }

  async function joinGroup(group: any) {
    if (!group?.id) return;
    const { error } = await supabase.from("conversation_members").insert({ conversation_id: group.id, user_id: userId, role: "member" });
    if (error && error.code !== "23505") return alert("پیوستن به گروه ناموفق بود: " + error.message);
    setQuery(""); setGroupResults([]); setView("chat");
    await load(group.id);
  }

  async function createGroup() {
    const title = groupTitle.trim();
    if (!title) return;
    const { data: c, error } = await supabase.from("conversations").insert({ title, is_group: true, created_by: userId }).select().single();
    if (error) return alert(error.message);
    const { error: memberError } = await supabase.from("conversation_members").insert({ conversation_id: c.id, user_id: userId, role: "owner" });
    if (memberError) { await supabase.from("conversations").delete().eq("id", c.id); return alert(memberError.message); }
    setGroupTitle(""); setNewGroup(false); setView("chat");
    await load(c.id);
  }

  async function toggleNotifications(value: boolean) {
    setNotifications(value);
    localStorage.setItem("fm-notifications", value ? "1" : "0");
    if (value && typeof Notification !== "undefined" && Notification.permission === "default") await Notification.requestPermission();
  }
  function changeFontScale(v: number) { setFontScale(v); localStorage.setItem("fm-fontscale", String(v)); }
  function toggleMute() {
    if (!active) return;
    const next = { ...muted, [active.id]: !muted[active.id] };
    setMuted(next); localStorage.setItem("fm-muted", JSON.stringify(next));
    headerNotice(next[active.id] ? "اعلان‌های این گفتگو بی‌صدا شد." : "اعلان‌های این گفتگو فعال شد.");
  }
  function headerNotice(message: string) { setShowHeaderMenu(false); setNotice(message); window.setTimeout(() => setNotice(""), 2500); }
  function markReadManually() { if (!active) return; touchRead(active.id); setUnread((u) => ({ ...u, [active.id]: 0 })); headerNotice("گفتگو خوانده‌شده شد."); }
  async function copyMessage(m: Msg) { try { await navigator.clipboard.writeText(m.body); headerNotice("کپی شد."); } catch { headerNotice("کپی ممکن نبود."); } }
  function changeTheme(t: "dark" | "light" | "system") { setTheme(t); localStorage.setItem("fm-theme", t); }

  async function toggleReaction(m: Msg, emoji: string) {
    if (!active || m.deleted_at) return;
    const has = reactions.some((r) => r.message_id === m.id && r.user_id === userId && r.emoji === emoji);
    if (has) {
      setReactions((x) => x.filter((r) => !(r.message_id === m.id && r.user_id === userId && r.emoji === emoji)));
      const { error } = await supabase.from("message_reactions").delete().eq("message_id", m.id).eq("user_id", userId).eq("emoji", emoji);
      if (error) alert(error.message);
    } else {
      const row: Reaction = { message_id: m.id, conversation_id: active.id, user_id: userId, emoji };
      setReactions((x) => [...x, row]);
      const { error } = await supabase.from("message_reactions").insert(row);
      if (error) { setReactions((x) => x.filter((r) => r !== row)); alert(friendlyError(error)); }
    }
  }

  async function pin(m: Msg | null) {
    if (!active) return;
    const { error } = await supabase.rpc("pin_message", { cid: active.id, mid: m ? m.id : null });
    if (error) return alert(error.message);
    await load();
  }

  async function forwardTo(c: Conv) {
    const m = fwd;
    if (!m) return;
    let from = m.forwarded_from || profile?.display_name || "کاربر";
    if (!m.forwarded_from && m.sender_id !== userId) {
      const { data } = await supabase.from("profiles").select("display_name,username").eq("id", m.sender_id).maybeSingle();
      from = data?.display_name || data?.username || "کاربر";
    }
    const { error } = await supabase.from("messages").insert({
      conversation_id: c.id, sender_id: userId, body: m.body, forwarded_from: from,
      attachment_url: m.attachment_url, attachment_name: m.attachment_name, attachment_type: m.attachment_type, attachment_size: m.attachment_size,
    });
    setFwd(null);
    if (error) return alert(friendlyError(error));
    headerNotice("پیام فوروارد شد.");
  }

  async function startRec() {
    if (!canPost || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return headerNotice("مرورگر شما ضبط صدا را پشتیبانی نمی‌کند.");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = []; cancelRec.current = false;
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        clearInterval(recTick.current); setRecording(false); setRecSec(0);
        if (cancelRec.current || !chunksRef.current.length) return;
        const type = (rec.mimeType || "audio/webm").split(";")[0];
        upload(new File(chunksRef.current, `voice-${Date.now()}.${type.includes("mp4") ? "m4a" : "webm"}`, { type }));
      };
      rec.start(); recRef.current = rec; setRecording(true); setRecSec(0);
      recTick.current = setInterval(() => setRecSec((s) => s + 1), 1000);
    } catch { headerNotice("دسترسی به میکروفون داده نشد."); }
  }
  function stopRec(cancel = false) { cancelRec.current = cancel; try { recRef.current?.stop(); } catch { /* ignore */ } }

  async function logout() { await supabase.auth.signOut(); location.href = "/"; }

  function startCall(withVideo: boolean) {
    const p = active?.peer;
    if (!active || active.is_group || !p) return headerNotice("تماس فقط در گفتگوی خصوصی ممکن است.");
    call.start(p.id, p.display_name || p.username || "کاربر", p.avatar_url || null, withVideo);
  }

  const q = query.trim().toLocaleLowerCase();
  const filtered = convs.filter((c) => !q || convTitle(c).toLocaleLowerCase().includes(q) || (c.last?.body || "").toLocaleLowerCase().includes(q));
  const showResults = cleanQuery(query).length >= 2;
  const headerStatus = typing ? "در حال نوشتن..."
    : !active ? "گفتگویی انتخاب نشده"
    : active.is_group ? (onlineIds.length ? `${onlineIds.length} نفر آنلاین` : "گروه")
    : onlineIds.length ? "آنلاین" : peerSeen ? "آخرین بازدید " + fmtDateTime(peerSeen) : "آفلاین";

  return <main className="shell"><section className="app" data-view={view}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-left"><div className="logo">N</div><div><div className="title">Nova</div><div className="sub">پیام‌رسان واقعی</div></div></div><button className="icon-btn" aria-label="تنظیمات" onClick={() => setShowSettings(true)}><Settings size={17} /></button></div>
      <div className="search"><Search size={16} /><input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جست‌وجوی گفتگو یا کاربر..." /></div>
      <div className="sidebar-actions"><button onClick={() => setNewGroup(true)}><Users size={15} /> گروه جدید</button><button disabled={uploading || !active} onClick={() => fileRef.current?.click()}><Plus size={15} /> {uploading ? "در حال ارسال..." : "فایل"}</button></div>
      <div className="chats">
        {showResults && groupResults.map((g) => <button className="chat user-result" key={"group-" + g.id} onClick={() => joinGroup(g)}>
          <Avatar label="گ" /><div className="chat-main"><div className="chat-top"><span className="chat-name">{g.title || "گروه بدون نام"}</span></div><div className="preview">پیوستن به گروه</div></div></button>)}
        {showResults && userResults.map((u) => <button className="chat user-result" key={u.id} onClick={() => openPrivateChat(u)}>
          <Avatar url={u.avatar_url} label="@" /><div className="chat-main"><div className="chat-top"><span className="chat-name">{u.display_name || "@" + u.username}</span></div><div className="preview">@{u.username} — شروع گفتگو</div></div></button>)}
        {filtered.map((c) => <button className={"chat " + (active?.id === c.id ? "active" : "")} key={c.id} onClick={() => openConv(c)}>
          <Avatar url={convAvatar(c)} label={convTitle(c)}>{!!unread[c.id] && <span className="unread">{unread[c.id] > 99 ? "99+" : unread[c.id]}</span>}</Avatar>
          <div className="chat-main"><div className="chat-top"><span className="chat-name">{convTitle(c)}{muted[c.id] && <BellOff size={11} style={{ marginInlineStart: 5, opacity: 0.6 }} />}</span><span className="time">{c.last ? fmtTime(c.last.created_at) : ""}</span></div><div className="preview">{preview(c.last)}</div></div></button>)}
        {!filtered.length && !showResults && <div className="preview" style={{ padding: 12, textAlign: "center" }}>هنوز گفتگویی ندارید. نام کاربری را جست‌وجو کنید.</div>}
      </div>
      <div className="profile"><Avatar url={profile?.avatar_url} label={profile?.display_name || "ن"} /><div className="chat-main"><div className="chat-name">{profile?.display_name || "کاربر"}</div><div className="preview">{profile?.username ? `@${profile.username}` : ""}</div></div><button className="icon-btn" aria-label="خروج" onClick={logout}><LogOut size={16} /></button></div>
    </aside>

    <section className="main" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) upload(f); }}>
      <header className="header"><div className="contact">
        <button className="icon-btn back-btn" aria-label="بازگشت" onClick={() => setView("list")}><ArrowRight size={18} /></button>
        <Avatar url={active ? convAvatar(active) : null} label={active ? convTitle(active) : "؟"}>{onlineIds.length > 0 && <span className="online" />}</Avatar>
        <div onClick={() => active && setShowInfo(true)} style={{ cursor: active ? "pointer" : "default" }}><h2>{active ? convTitle(active) : "گفتگو"}</h2><p>{headerStatus}</p></div></div>
        <div className="header-actions">
          <button className="icon-btn" aria-label="تماس صوتی" title="تماس صوتی" onClick={() => startCall(false)}><Phone size={17} /></button>
          <button className="icon-btn" aria-label="تماس تصویری" title="تماس تصویری" onClick={() => startCall(true)}><Video size={17} /></button>
          <div className="header-menu-wrap"><button className="icon-btn" aria-label="بیشتر" title="بیشتر" onClick={() => setShowHeaderMenu((v) => !v)}><MoreHorizontal size={17} /></button>
            {showHeaderMenu && <div className="header-menu">
              <button disabled={!active} onClick={() => { setShowInfo(true); setShowHeaderMenu(false); }}><Users size={15} /> اطلاعات {active?.is_group ? "گروه" : "کاربر"}</button>
              <button disabled={!active} onClick={() => { setChatSearch(""); setShowHeaderMenu(false); }}><Search size={15} /> جست‌وجو در این گفتگو</button>
              <button disabled={!active} onClick={toggleMute}><BellOff size={15} /> {active && muted[active.id] ? "فعال‌کردن اعلان" : "بی‌صدا کردن"}</button>
              <button disabled={!active} onClick={markReadManually}><CheckCheck size={15} /> علامت‌گذاری به‌عنوان خوانده‌شده</button>
              <button onClick={() => { setShowSettings(true); setShowHeaderMenu(false); }}><Settings size={15} /> تنظیمات</button></div>}</div>
        </div></header>

      {chatSearch !== null && <div className="chat-search">
        <Search size={15} /><input autoFocus value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && matches.length) setHit((h) => (e.shiftKey ? (h - 1 + matches.length) % matches.length : (h + 1) % matches.length)); }} placeholder="جست‌وجو در پیام‌ها..." />
        <span>{matches.length ? `${hit + 1} / ${matches.length}` : chatSearch.trim() ? "نتیجه‌ای نیست" : ""}</span>
        <button className="icon-btn" aria-label="قبلی" disabled={!matches.length} onClick={() => setHit((h) => (h - 1 + matches.length) % matches.length)}><ChevronUp size={15} /></button>
        <button className="icon-btn" aria-label="بعدی" disabled={!matches.length} onClick={() => setHit((h) => (h + 1) % matches.length)}><ChevronDown size={15} /></button>
        <button className="icon-btn" aria-label="بستن جست‌وجو" onClick={() => setChatSearch(null)}><X size={15} /></button></div>}

      {active && pinnedId && <div className="pin-bar" onClick={() => pinned && document.getElementById("msg-" + pinned.id)?.scrollIntoView({ block: "center", behavior: "smooth" })}>
        <Pin size={14} /><span>{pinned ? (pinned.deleted_at ? DELETED_TEXT : preview(pinned)).slice(0, 90) : "پیام سنجاق‌شده"}</span>
        {canPin && <button className="icon-btn" aria-label="برداشتن سنجاق" onClick={(e) => { e.stopPropagation(); pin(null); }}><PinOff size={14} /></button>}</div>}

      <div className="messages">
        {!active ? <div className="empty">{convs.length ? "یک گفتگو را انتخاب کنید" : "برای شروع، یک کاربر یا گروه را جست‌وجو کنید"}</div> : messages.map((m) => {
          const mine = m.sender_id === userId;
          const quoted = m.reply_to ? byId.get(m.reply_to) : undefined;
          const seen = peerRead !== null && Date.parse(m.created_at) <= peerRead;
          const href = safeUrl(m.attachment_url);
          const type = m.attachment_type || "";
          return <div id={"msg-" + m.id} className={"msg-row " + (mine ? "me" : "") + (matches[hit] === m.id ? " hit" : "")} key={m.id}><div className="msg">
            {!m.deleted_at && <div className="msg-actions">
              <button aria-label="پاسخ" onClick={() => { setReply(m); setEditing(null); }}><Reply size={12} /></button>
              <button aria-label="واکنش" onClick={() => setReactFor((v) => (v === m.id ? null : m.id))}><SmilePlus size={12} /></button>
              <button aria-label="فوروارد" onClick={() => setFwd(m)}><Forward size={12} /></button>
              {canPin && <button aria-label="سنجاق" onClick={() => pin(m)}><Pin size={12} /></button>}
              {!m.attachment_url && <button aria-label="کپی" onClick={() => copyMessage(m)}><Copy size={12} /></button>}
              {mine && <>{!m.attachment_url && <button aria-label="ویرایش" onClick={() => { setEditing(m); setReply(null); setText(m.body); }}><Pencil size={12} /></button>}<button aria-label="حذف" onClick={() => remove(m)}><Trash2 size={12} /></button></>}
            </div>}
            {reactFor === m.id && <div className="react-pop">{REACTS.map((e) => <button key={e} onClick={() => { toggleReaction(m, e); setReactFor(null); }}>{e}</button>)}</div>}
            {m.forwarded_from && !m.deleted_at && <div className="fwd">↪ فوروارد از {m.forwarded_from}</div>}
            {m.reply_to && <div className="reply-preview">↪ {quoted ? preview(quoted).slice(0, 80) : "پیام قدیمی‌تر"}</div>}
            {m.deleted_at ? <div style={{ opacity: 0.6, fontStyle: "italic" }}>{DELETED_TEXT}</div>
              : href ? (type.startsWith("image/") ? <a href={href} target="_blank" rel="noreferrer noopener" className="attachment"><img src={href} alt={m.attachment_name || "image"} /></a>
                : type.startsWith("video/") ? <video src={href} controls preload="metadata" style={{ maxWidth: 300, maxHeight: 260, borderRadius: 12 }} />
                : type.startsWith("audio/") ? <audio src={href} controls />
                : <a href={href} target="_blank" rel="noreferrer noopener" className="attachment"><FileText size={20} /><span>{m.attachment_name}{!!m.attachment_size && <small style={{ display: "block", opacity: 0.6 }}>{fmtSize(m.attachment_size)}</small>}</span></a>)
              : <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><Linkified text={m.body} me={profile?.username} /></div>}
            {!m.deleted_at && !!rxByMsg.get(m.id)?.size && <div className="reactions">{Array.from(rxByMsg.get(m.id)!.entries()).map(([emoji, g]) =>
              <button key={emoji} className={"chip" + (g.mine ? " mine" : "")} onClick={() => toggleReaction(m, emoji)}>{emoji} {g.count}</button>)}</div>}
            <div className="msg-meta"><span>{fmtTime(m.created_at)}</span>{m.edited_at && !m.deleted_at && <span>ویرایش‌شده</span>}{mine && (seen ? <CheckCheck size={12} /> : <Check size={12} />)}</div>
          </div></div>;
        })}
        <div ref={endRef} />
      </div>

      <div className="composer">
        {reply && <div className="composer-context"><Reply size={14} /> پاسخ به: {preview(reply).slice(0, 50)} <button aria-label="لغو پاسخ" onClick={() => setReply(null)}><X size={14} /></button></div>}
        {editing && <div className="composer-context"><Pencil size={14} /> ویرایش پیام <button aria-label="لغو ویرایش" onClick={() => { setEditing(null); setText(""); }}><X size={14} /></button></div>}
        <div className="composer-box">
          <button className="icon-btn" aria-label="پیوست" disabled={!canPost || uploading} onClick={() => fileRef.current?.click()}><Paperclip size={16} /></button>
          {recording ? <div className="rec"><span className="rec-dot" /> {fmtClock(recSec)}<button className="mini-btn" onClick={() => stopRec(true)}>لغو</button><button className="mini-btn" onClick={() => stopRec()}>ارسال</button></div> : <textarea value={text} disabled={!canPost} onChange={(e) => onText(e.target.value)}
            onPaste={(e) => { const f = e.clipboardData.files?.[0]; if (f) { e.preventDefault(); upload(f); } }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            placeholder={!active ? "ابتدا یک گفتگو را انتخاب کنید" : canPost ? "پیامتان را بنویسید..." : "فقط مدیران می‌توانند در این گروه پیام بفرستند"} />}
          {!recording && !text.trim() && <button className="icon-btn" aria-label="ضبط صدا" disabled={!canPost || uploading} onClick={startRec}><Mic size={16} /></button>}
          <button className="icon-btn" aria-label="ایموجی" disabled={!canPost} onClick={() => setShowEmoji(!showEmoji)}><Smile size={16} /></button>
          {showEmoji && <div className="emoji-picker">{EMOJIS.map((e) => <button key={e} onClick={() => { setText((x) => x + e); setShowEmoji(false); }}>{e}</button>)}</div>}
        </div>
        <button className="send" aria-label="ارسال" disabled={!canPost} onClick={send}><Send size={19} /></button>
        <input ref={fileRef} hidden type="file" accept="image/*,video/*,audio/*,.pdf,.zip,.doc,.docx,.txt" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
      </div>
    </section>

    {notice && <div className="toast">{notice}</div>}
    <CallOverlay {...call} />
    {fwd && <div className="modal-backdrop" onClick={() => setFwd(null)}><div className="modal" onClick={(e) => e.stopPropagation()}><button className="close" aria-label="بستن" onClick={() => setFwd(null)}><X /></button><h2>فوروارد به...</h2>
      {convs.map((c) => <button key={c.id} className="chat" style={{ width: "100%" }} onClick={() => forwardTo(c)}><Avatar url={convAvatar(c)} label={convTitle(c)} /><div className="chat-main"><div className="chat-name">{convTitle(c)}</div></div></button>)}</div></div>}
    {showSettings && <SettingsModal supabase={supabase} userId={userId} profile={profile} notifications={notifications} onToggleNotifications={toggleNotifications} fontScale={fontScale} onFontScale={changeFontScale} theme={theme} onTheme={changeTheme} onSaved={() => load()} onClose={() => setShowSettings(false)} onLogout={logout} />}
    {showInfo && active && <InfoPanel supabase={supabase} userId={userId} conv={active} onlineIds={onlineIds} onClose={() => setShowInfo(false)} onChanged={() => load()} onLeft={() => { setView("list"); load(); }} />}
    {newGroup && <div className="modal-backdrop"><div className="modal"><button className="close" aria-label="بستن" onClick={() => setNewGroup(false)}><X /></button><h2>ساخت گروه</h2>
      <input className="modal-input" value={groupTitle} onChange={(e) => setGroupTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") createGroup(); }} placeholder="نام گروه" autoFocus />
      <button className="primary" onClick={createGroup}>ساخت گروه</button></div></div>}
  </section></main>;
}
