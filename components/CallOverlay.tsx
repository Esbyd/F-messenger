"use client";
import { useEffect, useRef } from "react";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import type { useCall } from "./useCall";

type Api = ReturnType<typeof useCall>;

function StreamView({ stream, muted, className, hidden }: { stream: MediaStream | null; muted?: boolean; className?: string; hidden?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} style={hidden ? { position: "absolute", width: 1, height: 1, opacity: 0 } : undefined} />;
}

const STATUS: Record<string, string> = { calling: "در حال تماس...", incoming: "تماس ورودی", connecting: "در حال اتصال...", connected: "برقرار است", ended: "" };

export default function CallOverlay({ api }: { api: Api }) {
  const { call, localStream, remoteStream, muted, camOff } = api;
  if (!call) return null;
  const video = call.kind === "video";
  const ringing = call.status === "incoming";
  return <div className="call-overlay" role="dialog" aria-label="تماس">
    {/* Remote media must always be mounted (audio calls play through a hidden video element). */}
    <StreamView stream={remoteStream} className="call-remote" hidden={!video || call.status !== "connected"} />
    {video && localStream && call.status !== "incoming" && <StreamView stream={localStream} muted className="call-local" />}
    <div className="call-info">
      <div className="avatar" style={{ width: 96, height: 96, fontSize: 36, margin: "0 auto 14px" }}>{call.peerName.slice(0, 1)}</div>
      <h2 style={{ margin: 0 }}>{call.peerName}</h2>
      <p style={{ opacity: 0.8 }}>{call.status === "ended" ? call.note || "تماس پایان یافت." : `${video ? "تماس تصویری" : "تماس صوتی"} — ${STATUS[call.status]}`}</p>
    </div>
    <div className="call-actions">
      {ringing ? <>
        <button className="call-btn green" aria-label="پاسخ" onClick={api.accept}>{video ? <Video /> : <Phone />}</button>
        <button className="call-btn red" aria-label="رد تماس" onClick={api.decline}><PhoneOff /></button>
      </> : call.status !== "ended" && <>
        <button className={"call-btn" + (muted ? " off" : "")} aria-label="بی‌صدا" onClick={api.toggleMute}>{muted ? <MicOff /> : <Mic />}</button>
        {video && <button className={"call-btn" + (camOff ? " off" : "")} aria-label="دوربین" onClick={api.toggleCam}>{camOff ? <VideoOff /> : <Video />}</button>}
        <button className="call-btn red" aria-label="قطع تماس" onClick={api.hangup}><PhoneOff /></button>
      </>}
    </div>
  </div>;
}
