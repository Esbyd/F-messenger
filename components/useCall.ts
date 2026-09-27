"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type CallKind = "audio" | "video";
export type CallState = {
  id: string; peerId: string; peerName: string; kind: CallKind;
  dir: "out" | "in"; status: "calling" | "incoming" | "connecting" | "connected" | "ended"; note?: string;
};

const DEFAULT_ICE: RTCIceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
const RING_MS = 45000;

// STUN works on most home Wi-Fi. TURN (from /api/turn, if configured) is what makes mobile networks work.
async function getIceServers(): Promise<RTCIceServer[]> {
  try {
    const r = await fetch("/api/turn", { method: "POST" });
    if (r.ok) { const j = await r.json(); if (Array.isArray(j.iceServers) && j.iceServers.length) return [...DEFAULT_ICE, ...j.iceServers]; }
  } catch { /* fall back to STUN only */ }
  return DEFAULT_ICE;
}

/** 1:1 audio/video calls. Signaling goes through the `call_signals` table (protected by RLS + Realtime). */
export function useCall(supabase: SupabaseClient, userId: string) {
  const [call, setCall] = useState<CallState | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);

  const callRef = useRef<CallState | null>(null); callRef.current = call;
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localRef = useRef<MediaStream | null>(null);
  const offerRef = useRef<{ sdp: string; kind?: string } | null>(null);
  const iceBuf = useRef(new Map<string, RTCIceCandidateInit[]>());
  const ringTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const endRef = useRef<(note?: string, notifyPeer?: boolean, reason?: string) => void>(() => {});

  const signal = useCallback(async (to: string, callId: string, kind: string, payload: unknown) => {
    const { error } = await supabase.from("call_signals").insert({ call_id: callId, from_user: userId, to_user: to, kind, payload });
    if (error) console.error("call signal failed", error);
  }, [supabase, userId]);

  const cleanup = useCallback((note?: string) => {
    clearTimeout(ringTimer.current);
    pcRef.current?.close(); pcRef.current = null;
    localRef.current?.getTracks().forEach((t) => t.stop()); localRef.current = null;
    offerRef.current = null;
    setLocalStream(null); setRemoteStream(null); setMuted(false); setCamOff(false);
    const endedId = callRef.current?.id;
    setCall((c) => (c ? { ...c, status: "ended", note } : c));
    setTimeout(() => setCall((c) => (c && c.id === endedId ? null : c)), 1600);
  }, []);

  endRef.current = (note, notifyPeer = true, reason = "hangup") => {
    const c = callRef.current;
    if (!c || c.status === "ended") return;
    if (notifyPeer) signal(c.peerId, c.id, "hangup", { reason });
    cleanup(note);
  };

  const makePc = useCallback(async (callId: string, peerId: string) => {
    const pc = new RTCPeerConnection({ iceServers: await getIceServers() });
    pcRef.current = pc;
    pc.onicecandidate = (e) => { if (e.candidate) signal(peerId, callId, "ice", e.candidate.toJSON()); };
    pc.ontrack = (e) => setRemoteStream(e.streams[0] || new MediaStream([e.track]));
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setCall((c) => (c && c.id === callId ? { ...c, status: "connected" } : c));
      if (pc.connectionState === "failed") endRef.current("اتصال برقرار نشد. (شبکه‌ی شما ممکن است به سرور TURN نیاز داشته باشد.)", true);
    };
    return pc;
  }, [signal]);

  const media = (kind: CallKind) => navigator.mediaDevices.getUserMedia({ audio: true, video: kind === "video" });

  const start = useCallback(async (peerId: string, peerName: string, kind: CallKind): Promise<"ok" | "busy" | "unsupported"> => {
    if (callRef.current) return "busy";
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") return "unsupported";
    const id = crypto.randomUUID();
    callRef.current = { id, peerId, peerName, kind, dir: "out", status: "calling" };
    setCall(callRef.current);
    try {
      const stream = await media(kind); localRef.current = stream; setLocalStream(stream);
      const pc = await makePc(id, peerId);
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      await signal(peerId, id, "offer", { sdp: offer.sdp, kind });
      ringTimer.current = setTimeout(() => endRef.current("پاسخی داده نشد.", true), RING_MS);
    } catch { endRef.current("دسترسی به میکروفون یا دوربین ممکن نشد.", true); }
    return "ok";
  }, [makePc, signal]);

  const accept = useCallback(async () => {
    const c = callRef.current, offer = offerRef.current;
    if (!c || c.dir !== "in" || !offer) return;
    clearTimeout(ringTimer.current);
    setCall({ ...c, status: "connecting" });
    try {
      const stream = await media(c.kind); localRef.current = stream; setLocalStream(stream);
      const pc = await makePc(c.id, c.peerId);
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      for (const cand of iceBuf.current.get(c.id) || []) await pc.addIceCandidate(cand).catch(() => {});
      iceBuf.current.delete(c.id);
      const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
      await signal(c.peerId, c.id, "answer", { sdp: answer.sdp });
    } catch { endRef.current("دسترسی به میکروفون یا دوربین ممکن نشد.", true); }
  }, [makePc, signal]);

  // Incoming signals (only rows addressed to me are delivered, thanks to RLS + filter).
  useEffect(() => {
    const ch = supabase.channel("calls:" + userId)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "call_signals", filter: `to_user=eq.${userId}` }, async (payload) => {
        const s = payload.new as { id: string; call_id: string; from_user: string; kind: string; payload: any };
        supabase.from("call_signals").delete().eq("id", s.id).then(() => {});
        const cur = callRef.current;

        if (s.kind === "offer") {
          if (cur) { signal(s.from_user, s.call_id, "hangup", { reason: "busy" }); return; }
          const { data } = await supabase.from("profiles").select("display_name,username").eq("id", s.from_user).maybeSingle();
          const name = data?.display_name || data?.username || "کاربر";
          offerRef.current = s.payload;
          callRef.current = { id: s.call_id, peerId: s.from_user, peerName: name, kind: s.payload?.kind === "video" ? "video" : "audio", dir: "in", status: "incoming" };
          setCall(callRef.current);
          ringTimer.current = setTimeout(() => endRef.current("تماس بی‌پاسخ ماند.", false), RING_MS);
          if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted" && "serviceWorker" in navigator) {
            navigator.serviceWorker.ready.then((r) => r.showNotification("تماس ورودی", { body: name, tag: "call" })).catch(() => {});
          }
          return;
        }

        if (s.kind === "ice") {
          const pc = pcRef.current;
          if (cur && cur.id === s.call_id && pc?.remoteDescription) pc.addIceCandidate(s.payload).catch(() => {});
          else iceBuf.current.set(s.call_id, [...(iceBuf.current.get(s.call_id) || []), s.payload]);
          return;
        }

        if (!cur || cur.id !== s.call_id) return;
        if (s.kind === "answer" && pcRef.current) {
          clearTimeout(ringTimer.current);
          setCall({ ...cur, status: "connecting" });
          await pcRef.current.setRemoteDescription({ type: "answer", sdp: s.payload.sdp }).catch(() => {});
          for (const cand of iceBuf.current.get(cur.id) || []) await pcRef.current.addIceCandidate(cand).catch(() => {});
          iceBuf.current.delete(cur.id);
        }
        if (s.kind === "hangup") {
          const why = s.payload?.reason;
          endRef.current(why === "busy" ? "طرف مقابل مشغول است." : why === "declined" ? "تماس رد شد." : "تماس پایان یافت.", false);
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [supabase, userId, signal]);

  useEffect(() => () => { clearTimeout(ringTimer.current); pcRef.current?.close(); localRef.current?.getTracks().forEach((t) => t.stop()); }, []);

  const toggleMute = () => { localRef.current?.getAudioTracks().forEach((t) => { t.enabled = muted; }); setMuted(!muted); };
  const toggleCam = () => { localRef.current?.getVideoTracks().forEach((t) => { t.enabled = camOff; }); setCamOff(!camOff); };

  return {
    call, localStream, remoteStream, muted, camOff, start, accept, toggleMute, toggleCam,
    decline: () => endRef.current("", true, "declined"),
    hangup: () => endRef.current("تماس پایان یافت.", true),
  };
}
