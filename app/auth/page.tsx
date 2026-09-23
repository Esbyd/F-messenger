"use client";
import { FormEvent, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Mail, Lock, UserRound, Zap } from "lucide-react";

export default function AuthPage() {
  const supabase = createClient();
  const [mode, setMode] = useState<"login"|"register">("login");
  const [email,setEmail]=useState(""); const [password,setPassword]=useState(""); const [name,setName]=useState("");
  const [status,setStatus]=useState(""); const [loading,setLoading]=useState(false);

  async function signInWithGoogle() {
    setLoading(true); setStatus("");
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      setLoading(false);
      setStatus(error.message);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setLoading(true); setStatus("");
    const result = mode === "login"
      ? await supabase.auth.signInWithPassword({email,password})
      : await supabase.auth.signUp({email,password,options:{data:{name}}});
    setLoading(false);
    if (result.error) return setStatus(result.error.message);
    setStatus(mode==="login" ? "ورود موفق بود." : "ثبت‌نام انجام شد؛ اگر تأیید ایمیل فعال است، ایمیل خود را بررسی کنید.");
    if (mode==="login") location.href="/";
  }

  return <main className="auth-page" dir="rtl">
    <div className="auth-card">
      <div className="auth-logo"><Zap size={24}/></div>
      <h1>Nova</h1><p>پیام‌رسان سریع و خصوصی</p>
      <div className="auth-tabs"><button className={mode==="login"?"active":""} onClick={()=>setMode("login")}>ورود</button><button className={mode==="register"?"active":""} onClick={()=>setMode("register")}>ثبت‌نام</button></div>
      <form onSubmit={submit}>
        {mode==="register" && <label><UserRound size={16}/> نام نمایشی<input value={name} onChange={e=>setName(e.target.value)} required/></label>}
        <label><Mail size={16}/> ایمیل<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label>
        <label><Lock size={16}/> رمز عبور<input type="password" value={password} onChange={e=>setPassword(e.target.value)} minLength={6} required/></label>
        <button className="primary" disabled={loading}>{loading?"در حال انجام...":mode==="login"?"ورود":"ساخت حساب"}</button>
      </form>
      <div style={{display:"flex",alignItems:"center",gap:8,margin:"16px 0",color:"#888",fontSize:12}}>
        <span style={{flex:1,height:1,background:"#e5e5e5"}} />
        <span>یا</span>
        <span style={{flex:1,height:1,background:"#e5e5e5"}} />
      </div>
      <button type="button" className="primary" style={{background:"#fff",color:"#222",border:"1px solid #ddd"}} onClick={signInWithGoogle} disabled={loading}>
        {loading ? "در حال اتصال..." : "ادامه با Google"}
      </button>
      {status && <div className="auth-status">{status}</div>}
    </div>
  </main>;
}