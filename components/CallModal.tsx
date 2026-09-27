"use client";
import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { Avatar } from "./shared";

type Signal =
  | { kind: "invite"; callId: string; from: string; fromName: string; fromAvatar: string | null; video: boolean; conversationId: string }
  | { kind: "accept"; callId: string }
  | { kind: "decline"; callId: string; reason?: "declined" | "busy" }
  | { kind: "cancel"; callId: string }
  | { kind: "end"; callId: string }
  | { kind: "offer"; callId: string; sdp: RTCSessionDescriptionInit }
  | { kind: "answer"; callId: string; sdp: RTCSessionDescriptionInit }
  | { kind: "ice"; callId: string; candidate: RTCIceCandidateInit };

type Peer = { id: string; name: string; avatar: string | null };
type Phase = "idle" | "ringing-out" | "ringing-in" | "connecting" | "connected" | "ended";
const RING_TIMEOUT_MS = 30000;

// Open Relay Project (metered.ca): a free, public TURN server, no account needed.
// It is a shared community service with no uptime guarantee — fine for a personal
// or small-scale messenger, but if calls become unreliable later, get your own
// free 20GB/month key at metered.ca/tools/openrelay and swap the credentials below.
const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.relay.metered.ca:80" },
  { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
];

// Handles 1:1 voice/video calls: signaling rides Supabase Realtime broadcast
// (one channel per user for invites, one per call for the WebRTC handshake).
// Uses the free Open Relay Project TURN server so calls also work across mobile networks.
export function useCallManager(supabase: SupabaseClient, userId: string, myName: string, myAvatar: string | null) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [video, setVideo] = useState(false);
  const [peer, setPeer] = useState<Peer | null>(null);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const callIdRef = useRef<string | null>(null);
  const callChanRef = useRef<RealtimeChannel | null>(null);
  const inboxChanRef = useRef<RealtimeChannel | null>(null);
  const ringTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const durationTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const phaseRef = useRef<Phase>("idle"); phaseRef.current = phase;

  async function sendTo(userTarget: string, sig: Signal) {
    // Use a temporary channel and JOIN it before broadcasting. Calling send() on a
    // channel that is still in "joining" state can drop the signal.
    const ch = supabase.channel("calls:" + userTarget);
    try {
      const joined = await new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => { if (!done) { done = true; resolve(ok); } };
        ch.subscribe((status) => {
          if (status === "SUBSCRIBED") finish(true);
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") finish(false);
        });
        setTimeout(() => finish(false), 8000);
      });
      if (!joined) return false;
      const result = await ch.send({ type: "broadcast", event: "signal", payload: sig });
      return result === "ok";
    } finally {
      await supabase.removeChannel(ch);
    }
  }

  async function sendOnCall(sig: Signal) {
    const ch = callChanRef.current;
    if (!ch) return false;
    if (ch.state !== "joined") {
      const joined = await new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => { if (!done) { done = true; resolve(ok); } };
        const started = Date.now();
        const wait = () => {
          if (ch.state === "joined") return finish(true);
          if (Date.now() - started >= 8000) return finish(false);
          setTimeout(wait, 25);
        };
        wait();
      });
      if (!joined) return false;
    }
    const result = await ch.send({ type: "broadcast", event: "signal", payload: sig });
    if (result !== "ok") console.warn("call signal delivery failed:", sig.kind, result);
    return result === "ok";
  }


  function cleanup(next: Phase) {
    clearTimeout(ringTimer.current); clearInterval(durationTimer.current);
    pcRef.current?.getSenders().forEach((s) => s.track?.stop());
    pcRef.current?.close(); pcRef.current = null;
    if (callChanRef.current) { supabase.removeChannel(callChanRef.current); callChanRef.current = null; }
    setLocalStream((s) => { s?.getTracks().forEach((t) => t.stop()); return null; });
    setRemoteStream(null);
    pendingIce.current = [];
    setPhase(next); setSeconds(0); setMuted(false); setCamOff(false);
    if (next === "idle") { setPeer(null); callIdRef.current = null; }
  }

  async function buildPeerConnection(callId: string, withVideo: boolean, targetUserId: string) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcRef.current = pc;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: withVideo ? { facingMode: "user" } : false });
    setLocalStream(stream);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    const remote = new MediaStream();
    setRemoteStream(remote);
    pc.ontrack = (e) => {
      if (e.streams[0]) e.streams[0].getTracks().forEach((t) => {
        if (!remote.getTracks().some((rt) => rt.id === t.id)) remote.addTrack(t);
      });
      else if (!remote.getTracks().some((rt) => rt.id === e.track.id)) remote.addTrack(e.track);
    };
    // ICE candidates go on the per-call channel: both sides are already subscribed to it
    // (the caller since start(), the callee since it received the invite).
    pc.onicecandidate = (e) => { if (e.candidate) sendOnCall({ kind: "ice", callId, candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected" && phaseRef.current !== "connected") {
        setPhase("connected"); clearTimeout(ringTimer.current);
        durationTimer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
      }
      if (pc.connectionState === "failed") { setError("اتصال WebRTC برقرار نشد. ممکن است شبکه یا TURN مشکل داشته باشد."); cleanup("idle"); }
      if (pc.connectionState === "disconnected") setError("ارتباط شبکه ناپایدار است...");
    };
    return pc;
  }

  async function start(targetUserId: string, targetName: string, targetAvatar: string | null, withVideo: boolean) {
    if (phaseRef.current !== "idle") return;
    setError("");
    const callId = crypto.randomUUID();
    callIdRef.current = callId; setPeer({ id: targetUserId, name: targetName, avatar: targetAvatar }); setVideo(withVideo); setPhase("ringing-out");
    const callCh = supabase.channel("call:" + callId)
      .on("broadcast", { event: "signal" }, ({ payload }) => { void onCallSignal(payload as Signal, targetUserId); });
    callChanRef.current = callCh;
    const joined = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
      callCh.subscribe((status) => {
        if (status === "SUBSCRIBED") done(true);
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") done(false);
      });
      setTimeout(() => done(false), 8000);
    });
    if (!joined) { setError("اتصال سرویس تماس برقرار نشد."); cleanup("idle"); return; }
    const sent = await sendTo(targetUserId, { kind: "invite", callId, from: userId, fromName: myName, fromAvatar: myAvatar, video: withVideo, conversationId: "" });
    if (!sent) { setError("ارسال درخواست تماس ناموفق بود."); cleanup("idle"); return; }
    ringTimer.current = setTimeout(() => { sendTo(targetUserId, { kind: "cancel", callId }); setError("پاسخی داده نشد."); cleanup("idle"); }, RING_TIMEOUT_MS);
  }

  async function accept() {
    const callId = callIdRef.current, target = peer?.id;
    if (!callId || !target) return;
    clearTimeout(ringTimer.current); setPhase("connecting");
    try {
      await buildPeerConnection(callId, video, target);
      await sendOnCall({ kind: "accept", callId });
    } catch { setError("دسترسی به میکروفون یا دوربین داده نشد."); decline(); }
  }

  async function decline(reason: "declined" | "busy" = "declined") {
    const callId = callIdRef.current, target = peer?.id;
    if (callId && target) await sendOnCall({ kind: "decline", callId, reason });
    cleanup("idle");
  }

  async function hangup() {
    const callId = callIdRef.current, target = peer?.id;
    if (callId && target) {
      await sendOnCall({ kind: "end", callId });
      await sendTo(target, { kind: "end", callId });
    }
    cleanup("idle");
  }

  function toggleMute() { localStream?.getAudioTracks().forEach((t) => (t.enabled = muted)); setMuted((v) => !v); }
  function toggleCam() { localStream?.getVideoTracks().forEach((t) => (t.enabled = camOff)); setCamOff((v) => !v); }

  async function onCallSignal(sig: Signal, targetUserId: string) {
    if (sig.callId !== callIdRef.current) return;
    if (sig.kind === "accept") {
      setPhase("connecting");
      try {
        const pc = await buildPeerConnection(sig.callId, video, targetUserId);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const sdp = pc.localDescription || offer;
        if (!(await sendOnCall({ kind: "offer", callId: sig.callId, sdp }))) setError("ارسال اطلاعات تماس ناموفق بود.");
      } catch (e) {
        console.error("call offer failed", e);
        setError("ایجاد اتصال تماس ناموفق بود.");
      }
    } else if (sig.kind === "offer") {
      const pc = pcRef.current; if (!pc) return;
      try {
        await pc.setRemoteDescription(sig.sdp);
        for (const c of pendingIce.current) await pc.addIceCandidate(c).catch(() => {});
        pendingIce.current = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const sdp = pc.localDescription || answer;
        if (!(await sendOnCall({ kind: "answer", callId: sig.callId, sdp }))) setError("ارسال پاسخ تماس ناموفق بود.");
      } catch (e) {
        console.error("call answer failed", e);
        setError("پاسخ WebRTC ایجاد نشد.");
      }
    } else if (sig.kind === "answer") {
      const pc = pcRef.current; if (!pc) return;
      try {
        await pc.setRemoteDescription(sig.sdp);
        for (const c of pendingIce.current) await pc.addIceCandidate(c).catch(() => {});
        pendingIce.current = [];
      } catch (e) {
        console.error("call remote answer failed", e);
        setError("پاسخ تماس دریافت شد ولی اعمال نشد.");
      }
    } else if (sig.kind === "ice") {
      const pc = pcRef.current;
      if (pc?.remoteDescription) await pc.addIceCandidate(sig.candidate).catch(() => {});
      else pendingIce.current.push(sig.candidate);
    } else if (sig.kind === "decline") {
      setError(sig.reason === "busy" ? "کاربر در تماس دیگری است." : "تماس رد شد.");
      cleanup("idle");
    } else if (sig.kind === "cancel" || sig.kind === "end") {
      cleanup("idle");
    }
  }

  // Global listener: incoming invites addressed to me, from any open chat.
  useEffect(() => {
    const ch = supabase.channel("calls:" + userId).on("broadcast", { event: "signal" }, ({ payload }) => {
      const sig = payload as Signal;
      if (sig.kind === "invite") {
        if (phaseRef.current !== "idle") { supabase.channel("call:" + sig.callId).send({ type: "broadcast", event: "signal", payload: { kind: "decline", callId: sig.callId, reason: "busy" } }); return; }
        callIdRef.current = sig.callId; setPeer({ id: sig.from, name: sig.fromName, avatar: sig.fromAvatar }); setVideo(sig.video); setError(""); setPhase("ringing-in");
        const callCh = supabase.channel("call:" + sig.callId)
          .on("broadcast", { event: "signal" }, ({ payload: p2 }) => { void onCallSignal(p2 as Signal, sig.from); });
        callChanRef.current = callCh;
        callCh.subscribe((status) => {
          if (status !== "SUBSCRIBED") console.warn("incoming call channel status:", status);
        });
        ringTimer.current = setTimeout(() => cleanup("idle"), RING_TIMEOUT_MS);
      } else if (sig.kind === "cancel" && sig.callId === callIdRef.current) { cleanup("idle"); }
    }).subscribe();
    inboxChanRef.current = ch;
    return () => { supabase.removeChannel(ch); cleanup("idle"); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  return { phase, video, peer, muted, camOff, seconds, error, localStream, remoteStream, start, accept, decline, hangup, toggleMute, toggleCam };
}

export function CallOverlay(call: ReturnType<typeof useCallManager>) {
  const { phase, video, peer, muted, camOff, seconds, error, localStream, remoteStream, accept, decline, hangup, toggleMute, toggleCam } = call;
  const localRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (localRef.current) localRef.current.srcObject = localStream; }, [localStream]);
  useEffect(() => { if (remoteRef.current) remoteRef.current.srcObject = remoteStream; }, [remoteStream]);
  useEffect(() => { if (audioRef.current) audioRef.current.srcObject = remoteStream; }, [remoteStream]);

  if (phase === "idle") return error ? <div className="toast">{error}</div> : null;
  const label = phase === "ringing-out" ? "در حال تماس..." : phase === "ringing-in" ? (video ? "تماس تصویری" : "تماس صوتی") : phase === "connecting" ? "در حال اتصال..." : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return <div className="call-overlay">
    {remoteStream ? (video ? <video ref={remoteRef} autoPlay playsInline className="call-video remote" /> : <audio ref={audioRef} autoPlay />) : null}
    <div className="call-info"><Avatar url={peer?.avatar} label={peer?.name || "؟"} /><h2>{peer?.name}</h2><p>{label}</p></div>
    {video && localStream && (phase === "connecting" || phase === "connected") && <video ref={localRef} autoPlay playsInline muted className="call-video local" />}
    <div className="call-actions">
      {phase === "ringing-in" ? <>
        <button className="call-btn decline" aria-label="رد تماس" onClick={() => decline()}><PhoneOff size={22} /></button>
        <button className="call-btn accept" aria-label="پاسخ" onClick={accept}><Phone size={22} /></button>
      </> : <>
        {(phase === "connecting" || phase === "connected") && <>
          <button className="call-btn" aria-label={muted ? "فعال کردن میکروفون" : "قطع میکروفون"} onClick={toggleMute}>{muted ? <MicOff size={20} /> : <Mic size={20} />}</button>
          {video && <button className="call-btn" aria-label={camOff ? "روشن کردن دوربین" : "خاموش کردن دوربین"} onClick={toggleCam}>{camOff ? <VideoOff size={20} /> : <Video size={20} />}</button>}
        </>}
        <button className="call-btn decline" aria-label="پایان تماس" onClick={hangup}><PhoneOff size={22} /></button>
      </>}
    </div>
  </div>;
}
