"use client";
import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { Avatar } from "./shared";

type Signal =
  | { kind: "invite"; callId: string; from: string; fromName: string; fromAvatar: string | null; video: boolean }
  | { kind: "accept"; callId: string; from: string }
  | { kind: "offer"; callId: string; from: string; sdp: RTCSessionDescriptionInit }
  | { kind: "answer"; callId: string; from: string; sdp: RTCSessionDescriptionInit }
  | { kind: "ice"; callId: string; from: string; candidate: RTCIceCandidateInit }
  | { kind: "decline"; callId: string; from: string; reason?: "declined" | "busy" }
  | { kind: "cancel" | "end"; callId: string; from: string };

type Peer = { id: string; name: string; avatar: string | null };
type Phase = "idle" | "ringing-out" | "ringing-in" | "connecting" | "connected";
const RING_TIMEOUT_MS = 30000;

// Non-trickle ICE: the offer/answer is not sent until ICE gathering is complete.
// This removes the most common race in browser-to-browser calls where ICE candidates
// are broadcast before the other browser has joined the call channel.
const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.relay.metered.ca:80" },
  {
    urls: "turn:global.relay.metered.ca:80",
    username: "876e763937dae8c31f3dba5d",
    credential: "lXKh2fWftHcAxERu",
  },
  {
    urls: "turn:global.relay.metered.ca:80?transport=tcp",
    username: "876e763937dae8c31f3dba5d",
    credential: "lXKh2fWftHcAxERu",
  },
  {
    urls: "turn:global.relay.metered.ca:443",
    username: "876e763937dae8c31f3dba5d",
    credential: "lXKh2fWftHcAxERu",
  },
  {
    urls: "turns:global.relay.metered.ca:443?transport=tcp",
    username: "876e763937dae8c31f3dba5d",
    credential: "lXKh2fWftHcAxERu",
  },
];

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
  const ringTimer = useRef<ReturnType<typeof setTimeout> | undefined>();
  const durationTimer = useRef<ReturnType<typeof setInterval> | undefined>();
  const inboxRef = useRef<ReturnType<SupabaseClient["channel"]> | null>(null);
  const outboundRef = useRef<Map<string, { channel: ReturnType<SupabaseClient["channel"]>; ready: Promise<void> }>>(new Map());
  const inboxReadyRef = useRef<Promise<void> | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const remoteIceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const inviteSentRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;

  function stopMedia() {
    pcRef.current?.getSenders().forEach((s) => s.track?.stop());
    pcRef.current?.close();
    pcRef.current = null;
    setLocalStream((s) => { s?.getTracks().forEach((t) => t.stop()); return null; });
    setRemoteStream(null);
  }

  function cleanup(next: Phase = "idle") {
    clearTimeout(ringTimer.current);
    clearInterval(durationTimer.current);
    stopMedia();
    pendingIceRef.current = [];
    remoteIceQueueRef.current = [];
    inviteSentRef.current = false;
    for (const { channel } of outboundRef.current.values()) void supabase.removeChannel(channel);
    outboundRef.current.clear();
    setSeconds(0);
    setMuted(false);
    setCamOff(false);
    setPhase(next);
    if (next === "idle") {
      callIdRef.current = null;
      setPeer(null);
    }
  }

  async function getOutboundChannel(targetUserId: string) {
    const existing = outboundRef.current.get(targetUserId);
    if (existing) {
      await existing.ready;
      return existing.channel;
    }

    // IMPORTANT: Supabase Broadcast is topic-based. Sending to
    // `calls:<target>` does not deliver anything unless THIS client also
    // joins that topic. The old implementation only joined `calls:<userId>`,
    // so invites were sent to a topic the caller was not subscribed to.
    const channel = supabase.channel("calls:" + targetUserId, { config: { broadcast: { ack: true } } });
    let resolveReady!: () => void;
    let rejectReady!: (reason?: unknown) => void;
    let settled = false;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    outboundRef.current.set(targetUserId, { channel, ready });
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        if (!settled) { settled = true; resolveReady(); }
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        if (!settled) { settled = true; rejectReady(new Error(status)); }
      }
    });
    const timeout = setTimeout(() => {
      if (!settled) { settled = true; rejectReady(new Error("CALL_OUTBOX_TIMEOUT")); }
    }, 10000);
    try {
      await ready;
      return channel;
    } catch (e) {
      clearTimeout(timeout);
      outboundRef.current.delete(targetUserId);
      void supabase.removeChannel(channel);
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function sendTo(targetUserId: string, signal: Signal) {
    try {
      const ch = await getOutboundChannel(targetUserId);
      if (ch.state !== "joined") return false;
      const result = await ch.send({ type: "broadcast", event: "signal", payload: signal });
      if (result !== "ok") console.warn("call signal send failed", result, signal.kind);
      return result === "ok";
    } catch (e) {
      console.error("call signaling channel failed", targetUserId, signal.kind, e);
      return false;
    }
  }

  async function createPeer(withVideo: boolean, peerId: string) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("MEDIA_UNSUPPORTED");
    if (typeof RTCPeerConnection === "undefined") throw new Error("RTC_UNSUPPORTED");
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcRef.current = pc;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: withVideo ? { facingMode: "user" } : false });
    setLocalStream(stream);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    const remote = new MediaStream();
    setRemoteStream(remote);
    pc.ontrack = (e) => {
      const tracks = e.streams[0]?.getTracks() || [e.track];
      tracks.forEach((t) => { if (!remote.getTracks().some((x) => x.id === t.id)) remote.addTrack(t); });
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const candidate = e.candidate.toJSON();
      if (inviteSentRef.current) {
        void sendTo(peerId, { kind: "ice", callId: callIdRef.current || "", from: userId, candidate });
      } else {
        pendingIceRef.current.push(candidate);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        clearTimeout(ringTimer.current);
        setPhase("connected");
        clearInterval(durationTimer.current);
        durationTimer.current = setInterval(() => setSeconds((s) => s + 1), 1000);
      } else if (pc.connectionState === "failed") {
        setError("WebRTC نتوانست اتصال را برقرار کند. TURN یا محدودیت شبکه را بررسی کنید.");
        cleanup("idle");
      }
    };
    return pc;
  }

  async function start(targetUserId: string, targetName: string, targetAvatar: string | null, withVideo: boolean) {
    if (phaseRef.current !== "idle") return;
    setError("");
    const callId = crypto.randomUUID();
    callIdRef.current = callId;
    setPeer({ id: targetUserId, name: targetName, avatar: targetAvatar });
    setVideo(withVideo);
    setPhase("ringing-out");

    // Send the ring immediately. Do NOT request microphone/camera or contact TURN
    // before the callee answers; those operations can delay or block the ringtone.
    const sent = await sendTo(targetUserId, {
      kind: "invite", callId, from: userId, fromName: myName, fromAvatar: myAvatar, video: withVideo
    });
    if (!sent) {
      setError("ارسال تماس ناموفق بود. اتصال Realtime را بررسی کنید.");
      cleanup("idle");
      return;
    }
    ringTimer.current = setTimeout(async () => {
      await sendTo(targetUserId, { kind: "cancel", callId, from: userId });
      setError("پاسخی داده نشد.");
      cleanup("idle");
    }, RING_TIMEOUT_MS);
  }

  async function flushRemoteIce(pc: RTCPeerConnection) {
    const queued = remoteIceQueueRef.current.splice(0);
    for (const candidate of queued) {
      try { await pc.addIceCandidate(candidate); } catch (e) { console.warn("queued ICE candidate rejected", e); }
    }
  }

  async function accept() {
    if (phaseRef.current !== "ringing-in") return;
    const callId = callIdRef.current;
    const target = peer?.id;
    if (!callId || !target) return;
    clearTimeout(ringTimer.current);
    setPhase("connecting");
    // Acknowledge immediately, before touching camera/microphone. The caller then
    // creates the WebRTC offer and sends it through the same per-user inbox.
    const sent = await sendTo(target, { kind: "accept", callId, from: userId });
    if (!sent) {
      setError("پاسخ تماس ارسال نشد. اتصال Realtime را بررسی کنید.");
      cleanup("idle");
    }
  }


  async function decline(reason: "declined" | "busy" = "declined") {
    const callId = callIdRef.current, target = peer?.id;
    if (callId && target) await sendTo(target, { kind: "decline", callId, from: userId, reason });
    cleanup("idle");
  }

  async function hangup() {
    const callId = callIdRef.current, target = peer?.id;
    if (callId && target) await sendTo(target, { kind: "end", callId, from: userId });
    cleanup("idle");
  }

  function toggleMute() {
    localStream?.getAudioTracks().forEach((t) => { t.enabled = muted; });
    setMuted((v) => !v);
  }
  function toggleCam() {
    localStream?.getVideoTracks().forEach((t) => { t.enabled = camOff; });
    setCamOff((v) => !v);
  }

  useEffect(() => {
    let resolveReady!: () => void;
    let rejectReady!: (reason?: unknown) => void;
    let settled = false;
    inboxReadyRef.current = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    const ch = supabase.channel("calls:" + userId, { config: { broadcast: { ack: true } } });
    inboxRef.current = ch
      .on("broadcast", { event: "signal" }, async ({ payload }) => {
        const sig = payload as Signal;
        if (!sig || !sig.callId) return;

        if (sig.kind === "invite") {
          if (phaseRef.current !== "idle") {
            void sendTo(sig.from, { kind: "decline", callId: sig.callId, from: userId, reason: "busy" });
            return;
          }
          callIdRef.current = sig.callId;
          remoteIceQueueRef.current = [];
          setPeer({ id: sig.from, name: sig.fromName || "کاربر", avatar: sig.fromAvatar || null });
          setVideo(sig.video);
          setError("");
          setPhase("ringing-in");
          ringTimer.current = setTimeout(() => cleanup("idle"), RING_TIMEOUT_MS);
          return;
        }

        if (sig.callId !== callIdRef.current) return;
        if (sig.kind === "accept") {
          clearTimeout(ringTimer.current);
          setPhase("connecting");
          try {
            const pc = await createPeer(video, sig.from);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            const localOffer = pc.localDescription;
            if (!localOffer) throw new Error("NO_OFFER");
            await sendTo(sig.from, { kind: "offer", callId: sig.callId, from: userId, sdp: localOffer });
            inviteSentRef.current = true;
            const queued = pendingIceRef.current.splice(0);
            for (const candidate of queued) await sendTo(sig.from, { kind: "ice", callId: sig.callId, from: userId, candidate });
          } catch (e) {
            console.error("offer creation failed", e);
            setError(e instanceof DOMException && e.name === "NotAllowedError" ? "اجازه میکروفون/دوربین داده نشده است." : "شروع اتصال تماس ناموفق بود.");
            cleanup("idle");
          }
        } else if (sig.kind === "offer") {
          clearTimeout(ringTimer.current);
          setPhase("connecting");
          try {
            const pc = await createPeer(video, sig.from);
            await pc.setRemoteDescription(sig.sdp);
            await flushRemoteIce(pc);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            const localAnswer = pc.localDescription;
            if (!localAnswer) throw new Error("NO_ANSWER");
            await sendTo(sig.from, { kind: "answer", callId: sig.callId, from: userId, sdp: localAnswer });
            inviteSentRef.current = true;
            const queued = pendingIceRef.current.splice(0);
            for (const candidate of queued) await sendTo(sig.from, { kind: "ice", callId: sig.callId, from: userId, candidate });
          } catch (e) {
            console.error("answer creation failed", e);
            setError("پاسخ WebRTC ساخته نشد.");
            cleanup("idle");
          }
        } else if (sig.kind === "answer") {
          const pc = pcRef.current;
          if (!pc) return;
          clearTimeout(ringTimer.current);
          setPhase("connecting");
          pc.setRemoteDescription(sig.sdp).then(() => flushRemoteIce(pc)).catch((e) => {
            console.error("set answer failed", e);
            setError("پاسخ تماس دریافت شد ولی WebRTC نتوانست آن را اعمال کند.");
          });
        } else if (sig.kind === "ice") {
          const pc = pcRef.current;
          if (!pc || !pc.remoteDescription) {
            remoteIceQueueRef.current.push(sig.candidate);
          } else {
            pc.addIceCandidate(sig.candidate).catch((e) => console.warn("ICE candidate rejected", e));
          }
        } else if (sig.kind === "decline") {
          setError(sig.reason === "busy" ? "طرف مقابل مشغول است." : "تماس رد شد.");
          cleanup("idle");
        } else if (sig.kind === "cancel" || sig.kind === "end") {
          cleanup("idle");
        }
      });
    let alive = true;
    ch.subscribe((status) => {
      if (!alive && status === "SUBSCRIBED") return;
      if (status === "SUBSCRIBED") {
        if (!settled) { settled = true; resolveReady(); }
        console.info("call inbox subscribed", "calls:" + userId);
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.error("call inbox subscription failed:", status);
        if (!settled) { settled = true; rejectReady(new Error(status)); }
      } else {
        console.warn("call inbox status:", status);
      }
    });
    const readyTimeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectReady(new Error("CALL_INBOX_TIMEOUT"));
      }
    }, 10000);
    return () => {
      alive = false;
      clearTimeout(readyTimeout);
      if (!settled) { settled = true; rejectReady(new Error("CALL_INBOX_CLOSED")); }
      if (inboxRef.current === ch) inboxRef.current = null;
      inboxReadyRef.current = null;
      void supabase.removeChannel(ch);
      cleanup("idle");
    };
    // The manager must have exactly one inbox subscription for the logged-in user.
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
  useEffect(() => { if (audioRef.current) { audioRef.current.srcObject = remoteStream; void audioRef.current.play().catch(() => {}); } }, [remoteStream]);

  if (phase === "idle") return error ? <div className="toast">{error}</div> : null;
  const label = phase === "ringing-out" ? "در حال تماس..." : phase === "ringing-in" ? (video ? "تماس تصویری" : "تماس صوتی") : phase === "connecting" ? "در حال اتصال..." : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return <div className="call-overlay">
    {remoteStream ? (video ? <video ref={remoteRef} autoPlay playsInline className="call-video remote" /> : <audio ref={audioRef} autoPlay />) : null}
    <div className="call-info"><Avatar url={peer?.avatar} label={peer?.name || "؟"} /><h2>{peer?.name}</h2><p>{label}</p></div>
    {video && localStream && (phase === "connecting" || phase === "connected") && <video ref={localRef} autoPlay playsInline muted className="call-video local" />}
    <div className="call-actions">
      {phase === "ringing-in" ? <>
        <button className="call-btn decline" aria-label="رد تماس" onClick={() => void decline()}><PhoneOff size={22} /></button>
        <button className="call-btn accept" aria-label="پاسخ" onClick={() => void accept()}><Phone size={22} /></button>
      </> : <>
        {(phase === "connecting" || phase === "connected") && <>
          <button className="call-btn" aria-label={muted ? "فعال کردن میکروفون" : "قطع میکروفون"} onClick={toggleMute}>{muted ? <MicOff size={20} /> : <Mic size={20} />}</button>
          {video && <button className="call-btn" aria-label={camOff ? "روشن کردن دوربین" : "خاموش کردن دوربین"} onClick={toggleCam}>{camOff ? <VideoOff size={20} /> : <Video size={20} />}</button>}
        </>}
        <button className="call-btn decline" aria-label="پایان تماس" onClick={() => void hangup()}><PhoneOff size={22} /></button>
      </>}
    </div>
  </div>;
}
