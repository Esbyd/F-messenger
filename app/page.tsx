"use client";

import { useEffect, useMemo, useState } from "react";
import type { User } from "@supabase/supabase-js";
import Messenger from "@/components/Messenger";
import AuthPage from "@/app/auth/page";
import { createClient } from "@/lib/supabase/client";

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    // Remember an invite link (?join=CODE) so it still works after the user logs in.
    try { const j = new URLSearchParams(window.location.search).get("join"); if (j) localStorage.setItem("fm-join", j); } catch { /* ignore */ }
    let mounted = true;

    const init = async () => {
      const { data } = await supabase.auth.getUser();
      if (!mounted) return;
      const u = data.user ?? null;
      if (u) {
        const { data: profile } = await supabase.from("profiles").select("username,display_name").eq("id",u.id).maybeSingle();
        if (!profile?.username) {
          const base = (u.user_metadata?.user_name || u.user_metadata?.preferred_username || u.email?.split("@")[0] || "user").toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0,24) || "user";
          const { data: taken } = await supabase.from("profiles").select("username").ilike("username",`${base}%`).limit(50);
          const used = new Set((taken||[]).map((x:any)=>x.username));
          let candidate = base, n = 1;
          while (used.has(candidate)) candidate = `${base}${++n}`;
          await supabase.from("profiles").update({username:candidate,display_name:candidate}).eq("id",u.id);
        }
      }
      setUser(u);
      setLoading(false);
    };

    init();

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <div>در حال بارگذاری...</div>
      </main>
    );
  }

  if (!user) return <AuthPage />;
  return <Messenger userId={user.id} />;
}
