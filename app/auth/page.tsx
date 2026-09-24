"use client";
import { FormEvent, useMemo, useState } from "react";
import { Mail, Lock, UserRound, Zap, Chrome } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

const LOCAL_DOMAIN = "@f-messenger.local";
function normalizeUsername(v: string) { return v.trim().toLowerCase().replace(/[^a-z0-9_\-.]/g, ""); }
function usernameEmail(username: string) { return `${normalizeUsername(username)}${LOCAL_DOMAIN}`; }

export default function AuthPage() {
  const supabase = useMemo(() => createClient(), []);
  const [mode,setMode]=useState<"login"|"register">("login");
  const [loginKind,setLoginKind]=useState<"username"|"email">("username");
  const [username,setUsername]=useState(""); const [email,setEmail]=useState(""); const [password,setPassword]=useState("");
  const [status,setStatus]=useState(""); const [loading,setLoading]=useState(false);

  async function signInWithGoogle(){
    setLoading(true); setStatus("");
    const {error}=await supabase.auth.signInWithOAuth({provider:"google",options:{redirectTo:window.location.origin}});
    if(error){setLoading(false);setStatus(error.message);}
  }

  async function submit(e:FormEvent){
    e.preventDefault(); setLoading(true); setStatus("");
    if(mode==="register"){
      const u=normalizeUsername(username);
      if(u.length<3){setLoading(false);return setStatus("نام کاربری باید حداقل ۳ کاراکتر باشد.");}
      const {data:free}=await supabase.rpc("username_available",{u});
      if(free===false){setLoading(false);return setStatus("این نام کاربری قبلاً انتخاب شده است. نام دیگری انتخاب کنید.");}
      if(u!==username.trim().toLowerCase()){setUsername(u);}
      const {data,error}=await supabase.auth.signUp({email:usernameEmail(u),password,options:{data:{name:u,username:u}}});
      if(error){
        setLoading(false);
        if(error.message.toLowerCase().includes("already")||error.message.toLowerCase().includes("registered")) return setStatus("این نام کاربری قبلاً انتخاب شده است. نام دیگری انتخاب کنید.");
        return setStatus(error.message);
      }
      if(data.user){
        const {error:profileError}=await supabase.from("profiles").update({username:u,display_name:u}).eq("id",data.user.id);
        if(profileError){setLoading(false);return setStatus("ثبت نام انجام نشد: "+profileError.message);}
      }
      setLoading(false); setStatus("حساب ساخته شد. اکنون می‌توانید وارد شوید."); setMode("login"); setLoginKind("username"); setPassword("");
      return;
    }
    // Usernames can be changed in Settings, so look up the login email instead of guessing it.
    let loginEmail=email.trim();
    if(loginKind==="username"){
      const {data:mail}=await supabase.rpc("email_for_username",{u:normalizeUsername(username)});
      loginEmail=typeof mail==="string"&&mail?mail:usernameEmail(username);
    }
    const {error}=await supabase.auth.signInWithPassword({email:loginEmail,password});
    setLoading(false); if(error)return setStatus(error.message); location.href="/";
  }

  return <main className="auth-page" dir="rtl"><div className="auth-card">
    <div className="auth-logo"><Zap size={24}/></div><h1>F-messenger</h1><p>پیام‌رسان سریع و خصوصی</p>
    <div className="auth-tabs"><button className={mode==="login"?"active":""} onClick={()=>setMode("login")}>ورود</button><button className={mode==="register"?"active":""} onClick={()=>setMode("register")}>ثبت‌نام</button></div>
    {mode==="login"&&<div className="login-kind"><button className={loginKind==="username"?"active":""} onClick={()=>setLoginKind("username")}>نام کاربری</button><button className={loginKind==="email"?"active":""} onClick={()=>setLoginKind("email")}>ایمیل</button></div>}
    <form onSubmit={submit}>
      {mode==="register" ? <label><UserRound size={16}/> نام کاربری<input value={username} onChange={e=>setUsername(e.target.value)} placeholder="مثلاً emad_123" autoCapitalize="none" required/></label> : loginKind==="username" ? <label><UserRound size={16}/> نام کاربری<input value={username} onChange={e=>setUsername(e.target.value)} placeholder="نام کاربری" autoCapitalize="none" required/></label> : <label><Mail size={16}/> ایمیل<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" required/></label>}
      <label><Lock size={16}/> رمز عبور<input type="password" value={password} onChange={e=>setPassword(e.target.value)} minLength={6} required/></label>
      <button className="primary" disabled={loading}>{loading?"در حال انجام...":mode==="login"?"ورود":"ساخت حساب"}</button>
    </form>
    <div className="or"><span/><b>یا</b><span/></div>
    <button type="button" className="google-btn" onClick={signInWithGoogle} disabled={loading}><Chrome size={18}/> ورود با Google</button>
    {status&&<div className="auth-status">{status}</div>}
  </div></main>;
}
