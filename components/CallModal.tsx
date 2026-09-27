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
    const ch = supabase.channel("calls:" + userTarget);
    const result = await ch.send({ type: "broadcast", event: "signal", payload: sig });
    if (result !== "ok") console.warn("call invite signal was not delivered:", result);
  }

  async function sendOnCall(sig: Signal) {
    const ch = callChanRef.current;
    if (!ch) return false;
    // Supabase can silently reject/drop a broadcast while the channel is still joining.
    // Waiting for SUBSCRIBED prevents the accept/offer/answer handshake from racing the join.
    const state = ch.state;
    if (state !== "joined") {
      await new Promise<void>((resolve) => {
        const started = Date.now();
        const wait = () => {
          if (ch.state === "joined" || Date.now() - started > 8000) return resolve();
          setTimeout(wait, 25);
        };
        wait();
      });
    }
    if (ch.state !== "joined") {
      console.warn("call signaling channel is not joined:", ch.state);
      return false;
    }
    const result = await ch.send({ type: "broadcast", event: "signal", payload: sig });
    if (result !== "ok") console.warn("call signal was not delivered:", result);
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
    pc.ontrack = (e) => e.streams[0]?.getTracks().forEach((t) => remote.addTrack(t));
    // ICE candidates go on the per-call channel: both sides are already subscribed to it
    // (the caller since start(), the callee since it received the invite).
    pc.onicecandidate = (e) => { if (e.candidate) sendOnCall({ kind: "ice", callId, candidate: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected" && phaseRef.current !== "connected") {
        setPhase("connected"); clearTimeout(ringTimer.current);
        durationTimer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
      }
      if (pc.connectionState === "failed") { setError("تماس قطع شد."); cleanup("idle"); }
    };
    return pc;
  }

  async function start(targetUserId: string, targetName: string, targetAvatar: string | null, withVideo: boolean) {
    if (phaseRef.current !== "idle") return;
    setError("");
    const callId = crypto.randomUUID();
    callIdRef.current = callId; setPeer({ id: targetUserId, name: targetName, avatar: targetAvatar }); setVideo(withVideo); setPhase("ringing-out");
    const callCh = supabase.channel("call:" + callId)
      .on("broadcast", { event: "signal" }, ({ payload }) => onCallSignal(payload as Signal, targetUserId));
    callChanRef.current = callCh;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      callCh.subscribe((status) => {
        if (status === "SUBSCRIBED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") done();
      });
      setTimeout(done, 8000);
    });
    await sendTo(targetUserId, { kind: "invite", callId, from: userId, fromName: myName, fromAvatar: myAvatar, video: withVideo, conversationId: "" });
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
      const pc = await buildPeerConnection(sig.callId, video, targetUserId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendOnCall({ kind: "offer", callId: sig.callId, sdp: offer });
    } else if (sig.kind === "offer") {
      const pc = pcRef.current; if (!pc) return;
      await pc.setRemoteDescription(sig.sdp);
      for (const c of pendingIce.current) await pc.addIceCandidate(c).catch(() => {});
      pendingIce.current = [];
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendOnCall({ kind: "answer", callId: sig.callId, sdp: answer });
    } else if (sig.kind === "answer") {
      const pc = pcRef.current; if (!pc) return;
      await pc.setRemoteDescription(sig.sdp);
      for (const c of pendingIce.current) await pc.addIceCandidate(c).catch(() => {});
      pendingIce.current = [];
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
          .on("broadcast", { event: "signal" }, ({ payload: p2 }) => onCallSignal(p2 as Signal, sig.from));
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
  useEffect(() => { if (localRef.current) localRef.current.srcObject = localStream; }, [localStream]);
  useEffect(() => { if (remoteRef.current) remoteRef.current.srcObject = remoteStream; }, [remoteStream]);

  if (phase === "idle") return error ? <div className="toast">{error}</div> : null;
  const label = phase === "ringing-out" ? "در حال تماس..." : phase === "ringing-in" ? (video ? "تماس تصویری" : "تماس صوتی") : phase === "connecting" ? "در حال اتصال..." : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return <div className="call-overlay">
    {video && remoteStream && phase === "connected" ? <video ref={remoteRef} autoPlay playsInline className="call-video remote" /> : null}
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
