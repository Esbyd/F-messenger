"use client";

import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import Messenger from "@/components/Messenger";
import AuthPage from "@/app/auth/page";
import { createClient } from "@/lib/supabase/client";

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const supabase = createClient();

  useEffect(() => {
    let mounted = true;

    supabase.auth.getUser().then(({ data }) => {
      if (!mounted) return;
      setUser(data.user ?? null);
      setLoading(false);
    });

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
