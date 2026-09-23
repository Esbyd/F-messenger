"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Check, CheckCheck, FileText, Image as ImageIcon, MoreHorizontal, Paperclip, Plus, Search, Send, Settings, Smile, Users, Video, Phone, X, Reply, Pencil, Trash2, Bell, LogOut } from "lucide-react";

type Msg={id:string;conversation_id:string;sender_id:string;body:string;created_at:string;edited_at?:string|null;reply_to?:string|null;attachment_url?:string|null;attachment_name?:string|null;attachment_type?:string|null;deleted_at?:string|null;};
type Conv={id:string;title:string|null;is_group:boolean;last?:Msg;member_count?:number;};

const EMOJIS=["😀","😂","😍","🥹","😎","👍","❤️","🔥","🎉","🙌","😅","🤝","✨","🚀","😢","😡"];

export default function Messenger({userId}:{userId:string}) {
  const supabase=useMemo(()=>createClient(),[]);
  const [convs,setConvs]=useState<Conv[]>([]); const [active,setActive]=useState<Conv|null>(null);
  const [messages,setMessages]=useState<Msg[]>([]); const [text,setText]=useState(""); const [query,setQuery]=useState("");
  const [reply,setReply]=useState<Msg|null>(null); const [editing,setEditing]=useState<Msg|null>(null);
  const [typing,setTyping]=useState(false); const [showSettings,setShowSettings]=useState(false); const [showEmoji,setShowEmoji]=useState(false); const [showHeaderMenu,setShowHeaderMenu]=useState(false); const [notifications,setNotifications]=useState(true); const [notice,setNotice]=useState("");
  const [profile,setProfile]=useState<any>(null); const [userResults,setUserResults]=useState<any[]>([]); const [groupResults,setGroupResults]=useState<any[]>([]); const [newGroup,setNewGroup]=useState(false); const [groupTitle,setGroupTitle]=useState("");
  const fileRef=useRef<HTMLInputElement>(null); const timer=useRef<any>(null); const searchRef=useRef<HTMLInputElement>(null); const messagesEndRef=useRef<HTMLDivElement>(null);

  async function load() {
    const {data:p}=await supabase.from("profiles").select("*").eq("id",userId).single(); setProfile(p);

    // Load memberships first, then fetch conversations directly.
    // This avoids nested-relation/RLS issues that can make groups disappear from search.
    const {data:memberships,error:membershipError}=await supabase
      .from("conversation_members")
      .select("conversation_id")
      .eq("user_id",userId);

    if(membershipError){
      console.error("conversation membership load failed",membershipError);
      setConvs([]);
      return;
    }

    const ids=(memberships||[]).map((x:any)=>x.conversation_id).filter(Boolean);
    if(!ids.length){setConvs([]);return;}

    const {data:conversationRows,error:conversationError}=await supabase
      .from("conversations")
      .select("id,title,is_group,created_at")
      .in("id",ids);

    if(conversationError){
      console.error("conversation load failed",conversationError);
      setConvs([]);
      return;
    }

    const enriched=await Promise.all((conversationRows||[]).map(async (c:any)=>{
      const {data:last}=await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id",c.id)
        .is("deleted_at",null)
        .order("created_at",{ascending:false})
        .limit(1)
        .maybeSingle();
      return {...c,last};
    }));

    enriched.sort((a:any,b:any)=>new Date(b.last?.created_at||b.created_at||0).getTime()-new Date(a.last?.created_at||a.created_at||0).getTime());
    setConvs(enriched);
    if(!active&&enriched[0]) setActive(enriched[0]);
  }
  async function loadMessages(c:Conv) {
    const {data}=await supabase.from("messages").select("*").eq("conversation_id",c.id).order("created_at");
    setMessages(data||[]);
    await supabase.from("message_receipts").upsert({conversation_id:c.id,user_id:userId,last_read_at:new Date().toISOString()});
  }
  useEffect(()=>{load(); const saved=localStorage.getItem("fm-notifications"); if(saved!==null) setNotifications(saved==="1"); const key=(e:KeyboardEvent)=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();searchRef.current?.focus();} if(e.key==="Escape"){setShowEmoji(false);setShowHeaderMenu(false);setNotice("");}}; window.addEventListener("keydown",key); return()=>window.removeEventListener("keydown",key);},[]);
  useEffect(()=>{if(active) loadMessages(active);},[active?.id]);
  useEffect(()=>{
    let cancelled=false;
    const run=async()=>{
      const q=query.trim();
      if(q.length<2){setUserResults([]);setGroupResults([]);return;}

      const [{data:users},{data:groups}]=await Promise.all([
        supabase.from("profiles").select("id,username,display_name,avatar_url").neq("id",userId).or(`username.ilike.%${q}%,display_name.ilike.%${q}%`).limit(12),
        supabase.from("conversations").select("id,title,is_group,created_at").eq("is_group",true).ilike("title",`%${q}%`).limit(12)
      ]);

      if(!cancelled){
        setUserResults(users||[]);
        setGroupResults(groups||[]);
      }
    };
    run();
    return()=>{cancelled=true;};
  },[query,userId]);
  useEffect(()=>{messagesEndRef.current?.scrollIntoView({behavior:"smooth"});},[messages.length]);

  useEffect(()=>{
    if(!active) return;
    const channel=supabase.channel("chat:"+active.id)
      .on("postgres_changes",{event:"INSERT",schema:"public",table:"messages",filter:`conversation_id=eq.${active.id}`},payload=>setMessages(x=>x.some(m=>m.id===payload.new.id)?x:[...x,payload.new as Msg]))
      .on("postgres_changes",{event:"UPDATE",schema:"public",table:"messages",filter:`conversation_id=eq.${active.id}`},payload=>setMessages(x=>x.map(m=>m.id===payload.new.id?payload.new as Msg:m)))
      .on("broadcast",{event:"typing"},({payload})=>{if(payload.userId!==userId){setTyping(!!payload.typing);}});
    channel.subscribe();
    return()=>{supabase.removeChannel(channel);};
  },[active?.id,userId]);

  function broadcastTyping(value:boolean){ if(!active)return; const ch=supabase.channel("chat:"+active.id); ch.send({type:"broadcast",event:"typing",payload:{userId,typing:value}}); }
  function onText(v:string){setText(v); broadcastTyping(true); clearTimeout(timer.current); timer.current=setTimeout(()=>broadcastTyping(false),900);}

  async function send() {
    const body=text.trim(); if(!active||!body)return;
    if(editing){
      const {data,error}=await supabase.from("messages").update({body,edited_at:new Date().toISOString()}).eq("id",editing.id).eq("sender_id",userId).select().single();
      if(error)return alert(error.message);
      if(data)setMessages(x=>x.map(m=>m.id===data.id?data as Msg:m));
      setEditing(null);
    }
    else {
      const {data,error}=await supabase.from("messages").insert({conversation_id:active.id,sender_id:userId,body,reply_to:reply?.id||null}).select().single();
      if(error)return alert(error.message);
      if(data)setMessages(x=>x.some(m=>m.id===data.id)?x:[...x,data as Msg]);
    }
    setText("");setReply(null);broadcastTyping(false);
  }
  async function remove(m:Msg){await supabase.from("messages").update({deleted_at:new Date().toISOString(),body:"این پیام حذف شد."}).eq("id",m.id).eq("sender_id",userId);}
  async function upload(file:File){
    try{
      const fd=new FormData();fd.append("file",file);
      const r=await fetch("/api/upload",{method:"POST",body:fd});
      const x=await r.json().catch(()=>({error:"پاسخ نامعتبر از سرور"}));
      if(!r.ok)return alert(x.error||"آپلود ناموفق");
      if(active){
        const {error}=await supabase.from("messages").insert({conversation_id:active.id,sender_id:userId,body:x.name,attachment_url:x.url,attachment_name:x.name,attachment_type:x.type});
        if(error) alert(error.message);
      }
    }catch(e){ alert("آپلود ناموفق بود."); }
  }
  async function openPrivateChat(target:any){
    if(!target?.id||target.id===userId)return;
    const {data:conversationId,error}=await supabase.rpc("create_private_conversation",{target_user_id:target.id});
    if(error)return alert("ساخت گفتگوی خصوصی ناموفق بود: "+error.message);
    const {data:conv,error:loadError}=await supabase.from("conversations").select("id,title,is_group").eq("id",conversationId).single();
    if(loadError||!conv)return alert("گفتگوی خصوصی ساخته شد اما بارگذاری آن ناموفق بود.");
    setQuery("");setUserResults([]);await load();setActive(conv);
  }

  async function joinGroup(group:any){
    if(!group?.id)return;
    const {error}=await supabase.from("conversation_members").insert({conversation_id:group.id,user_id:userId,role:"member"});
    if(error && !error.message.toLowerCase().includes("duplicate")) return alert("پیوستن به گروه ناموفق بود: "+error.message);
    setQuery("");
    setGroupResults([]);
    await load();
    const joined=convs.find(c=>c.id===group.id)||group;
    setActive(joined);
  }

  async function createGroup(){
    if(!groupTitle.trim())return;
    const {data:c,error}=await supabase.from("conversations").insert({title:groupTitle.trim(),is_group:true,created_by:userId}).select().single();
    if(error)return alert(error.message);
    const {error:memberError}=await supabase.from("conversation_members").insert({conversation_id:c.id,user_id:userId,role:"owner"});
    if(memberError){await supabase.from("conversations").delete().eq("id",c.id); return alert(memberError.message);}
    setGroupTitle("");setNewGroup(false);await load();setActive(c);
  }
  function toggleNotifications(value:boolean){setNotifications(value);localStorage.setItem("fm-notifications",value?"1":"0");}
  async function markRead(){if(!active)return; await supabase.from("message_receipts").upsert({conversation_id:active.id,user_id:userId,last_read_at:new Date().toISOString()}); headerNotice("گفتگو خوانده‌شده شد.");}
  function headerNotice(message:string){setShowHeaderMenu(false);setNotice(message);window.setTimeout(()=>setNotice(""),2500);}
  async function logout(){await supabase.auth.signOut();location.href="/auth";}

  const normalizedQuery=query.trim().toLocaleLowerCase();
  const filtered=convs.filter(c=>{
    if(!normalizedQuery)return true;
    const title=(c.title||"گفتگوی خصوصی").toLocaleLowerCase();
    const lastBody=(c.last?.body||"").toLocaleLowerCase();
    return title.includes(normalizedQuery)||lastBody.includes(normalizedQuery);
  });
  return <main className="shell"><section className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brand-left"><div className="logo">N</div><div><div className="title">Nova</div><div className="sub">پیام‌رسان واقعی</div></div></div><button className="icon-btn" onClick={()=>setShowSettings(true)}><Settings size={17}/></button></div>
      <div className="search"><Search size={16}/><input ref={searchRef} value={query} onChange={e=>setQuery(e.target.value)} placeholder="جست‌وجوی گفتگو..." /></div>
      <div className="sidebar-actions"><button onClick={()=>setNewGroup(true)}><Users size={15}/> گروه جدید</button><button onClick={()=>fileRef.current?.click()}><Plus size={15}/> فایل</button></div>
      <div className="chats">{query.trim().length>=2&&groupResults.map(g=><button className="chat user-result" key={"group-"+g.id} onClick={()=>joinGroup(g)}>
        <div className="avatar">گ</div><div className="chat-main"><div className="chat-top"><span className="chat-name">{g.title||"گروه بدون نام"}</span></div><div className="preview">پیوستن به گروه</div></div>
      </button>)}{query.trim().length>=2&&userResults.map(u=><button className="chat user-result" key={u.id} onClick={()=>openPrivateChat(u)}>
        <div className="avatar">@</div><div className="chat-main"><div className="chat-top"><span className="chat-name">@{u.username}</span></div><div className="preview">شروع گفتگوی خصوصی</div></div>
      </button>)}{filtered.map(c=><button className={"chat "+(active?.id===c.id?"active":"")} key={c.id} onClick={()=>setActive(c)}>
        <div className="avatar">{c.is_group?"گ":"ک"}<span className="online"/></div><div className="chat-main"><div className="chat-top"><span className="chat-name">{c.title||"گفتگوی خصوصی"}</span><span className="time">{c.last?new Date(c.last.created_at).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit"}):""}</span></div><div className="preview">{c.last?.body||"گفتگوی جدید"}</div></div>
      </button>)}</div>
      <div className="profile"><div className="avatar">{(profile?.display_name||"ن").slice(0,1)}</div><div className="chat-main"><div className="chat-name">{profile?.display_name||"کاربر"}</div><div className="preview">{profile?.username?`@${profile.username}`:"آنلاین"}</div></div><button className="icon-btn" onClick={logout}><LogOut size={16}/></button></div>
    </aside>
    <section className="main">
      <header className="header"><div className="contact"><div className="avatar">{active?.is_group?"گ":"ک"}<span className="online"/></div><div><h2>{active?.title||"گفتگو"}</h2><p>{typing?"در حال نوشتن...":active?"آنلاین":"گفتگویی انتخاب نشده"}</p></div></div><div className="header-actions"><button className="icon-btn" title="تماس صوتی" onClick={()=>headerNotice("تماس صوتی هنوز در این نسخه فعال نشده است.")}><Phone size={17}/></button><button className="icon-btn" title="تماس تصویری" onClick={()=>headerNotice("تماس تصویری هنوز در این نسخه فعال نشده است.")}><Video size={17}/></button><div className="header-menu-wrap"><button className="icon-btn" title="بیشتر" onClick={()=>setShowHeaderMenu(v=>!v)}><MoreHorizontal size={17}/></button>{showHeaderMenu&&<div className="header-menu"><button onClick={()=>{setShowSettings(true);setShowHeaderMenu(false)}}><Settings size={15}/> تنظیمات</button><button onClick={()=>headerNotice("جست‌وجو با Ctrl+K فعال است.")}><Search size={15}/> جست‌وجوی گفتگو</button><button onClick={markRead}><CheckCheck size={15}/> علامت‌گذاری به‌عنوان خوانده‌شده</button></div>}</div></div></header>
      <div className="messages">{!active?<div className="empty">یک گفتگو را انتخاب کنید</div>:messages.map(m=><div className={"msg-row "+(m.sender_id===userId?"me":"")} key={m.id}>
        <div className="msg"><div className="msg-actions"><button onClick={()=>setReply(m)}><Reply size={12}/></button>{m.sender_id===userId&&<><button onClick={()=>{setEditing(m);setText(m.body)}}><Pencil size={12}/></button><button onClick={()=>remove(m)}><Trash2 size={12}/></button></>}</div>
        {m.reply_to&&<div className="reply-preview">↪ پاسخ به پیام</div>
        }{m.attachment_url?<a href={m.attachment_url} target="_blank" rel="noreferrer" className="attachment">{m.attachment_type?.startsWith("image/")?<img src={m.attachment_url} alt={m.attachment_name||"image"}/>:<><FileText size={20}/>{m.attachment_name}</>}</a>:<div>{m.body}</div>}
        <div className="msg-meta"><span>{new Date(m.created_at).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit"})}</span>{m.edited_at&&<span>ویرایش‌شده</span>}{m.sender_id===userId&&<CheckCheck size={12}/>}</div></div></div>)}</div><div ref={messagesEndRef}/>
      <div className="composer">{reply&&<div className="composer-context"><Reply size={14}/> پاسخ به پیام <button onClick={()=>setReply(null)}><X size={14}/></button></div>}{editing&&<div className="composer-context"><Pencil size={14}/> ویرایش پیام <button onClick={()=>setEditing(null)}><X size={14}/></button></div>}
        <div className="composer-box"><button className="icon-btn" onClick={()=>fileRef.current?.click()}><Paperclip size={16}/></button><textarea value={text} onChange={e=>onText(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();send()}}} placeholder="پیامتان را بنویسید..." /><button className="icon-btn" onClick={()=>setShowEmoji(!showEmoji)}><Smile size={16}/></button>{showEmoji&&<div className="emoji-picker">{EMOJIS.map(e=><button key={e} onClick={()=>{setText(x=>x+e);setShowEmoji(false)}}>{e}</button>)}</div>}</div><button className="send" onClick={send}><Send size={19}/></button>
        <input ref={fileRef} hidden type="file" accept="image/*,.pdf,.zip,.doc,.docx,.txt" onChange={e=>e.target.files?.[0]&&upload(e.target.files[0])}/></div>
    </section>
    {notice&&<div className="toast">{notice}</div>}{showSettings&&<div className="modal-backdrop" onClick={()=>setShowSettings(false)}><div className="modal" onClick={e=>e.stopPropagation()}><button className="close" onClick={()=>setShowSettings(false)}><X/></button><h2>تنظیمات</h2><div className="setting-row"><Bell/> اعلان‌ها <input type="checkbox" checked={notifications} onChange={e=>toggleNotifications(e.target.checked)}/></div><div className="setting-row"><Users/> پروفایل عمومی <span>{profile?.display_name||"کاربر"}</span></div><button className="primary" onClick={logout}>خروج از حساب</button></div></div>}
    {newGroup&&<div className="modal-backdrop"><div className="modal"><button className="close" onClick={()=>setNewGroup(false)}><X/></button><h2>ساخت گروه</h2><input className="modal-input" value={groupTitle} onChange={e=>setGroupTitle(e.target.value)} placeholder="نام گروه"/><button className="primary" onClick={createGroup}>ساخت گروه</button></div></div>}
  </section></main>
}