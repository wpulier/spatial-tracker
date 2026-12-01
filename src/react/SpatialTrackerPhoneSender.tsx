"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, RefreshCw, ScanLine, SwitchCamera, Wifi, X } from "lucide-react";
import { TRACKER_RTC_CONFIG } from "../sources/phone-qr-source";

type SenderStage = "idle" | "starting" | "connecting" | "live" | "error";

interface RoomPollResponse {
  ok?: boolean;
  room?: {
    roomCode: string;
    senderId: string | null;
    answerSdp: string | null;
    viewerCandidates: Array<{
      candidate: string;
      sdpMid?: string | null;
      sdpMLineIndex?: number | null;
    }>;
  };
}

export interface SpatialTrackerPhoneSenderProps {
  signalingUrl?: string;
  initialRoomCode?: string;
}

/**
 * Standalone mobile WebRTC room-camera sender for @spatial-tracker/sdk.
 * Defaults to room-friendly 720p/30fps with front/rear lens flip and wake lock.
 */
export function SpatialTrackerPhoneSender({
  signalingUrl = "/api/tracker/camera-room",
  initialRoomCode = "",
}: SpatialTrackerPhoneSenderProps) {
  const cleanInitial = initialRoomCode
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12);

  const [roomCode, setRoomCode] = useState(cleanInitial);
  const [stage, setStage] = useState<SenderStage>("idle");
  const [statusNote, setStatusNote] = useState(
    cleanInitial
      ? "Tap Start to stream this phone as your Spatial Tracker room camera."
      : "Enter the 6-letter Tracker room code shown on your computer.",
  );
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const facingRef = useRef<"user" | "environment">("user");

  const stopSession = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    try {
      pcRef.current?.close();
    } catch {
      // ignore
    }
    pcRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
    setStage("idle");
    setStatusNote("Tracker camera stopped. Tap Start anytime to reconnect.");
  }, []);

  useEffect(() => stopSession, [stopSession]);

  const flipLens = useCallback(async () => {
    const nextFacing = facingRef.current === "user" ? "environment" : "user";
    facingRef.current = nextFacing;
    setFacingMode(nextFacing);
    if (!pcRef.current) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      const newTrack = fresh.getVideoTracks()[0];
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender && newTrack) await sender.replaceTrack(newTrack);
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
      }
      streamRef.current = fresh;
      if (videoRef.current) {
        videoRef.current.srcObject = fresh;
        void videoRef.current.play().catch(() => {});
      }
    } catch {
      // ignore flip error
    }
  }, []);

  const startStreaming = useCallback(async () => {
    const cleanCode = roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (cleanCode.length < 4) {
      setStage("error");
      setStatusNote("Please enter the 6-letter room code shown on your computer.");
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setStage("error");
      setStatusNote("Open this link in Safari (iOS) or Chrome (Android) over HTTPS.");
      return;
    }

    stopSession();
    setStage("starting");
    setStatusNote("Opening room tracker camera…");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingRef.current },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }

      const navWake = navigator as Navigator & {
        wakeLock?: { request: (kind: "screen") => Promise<{ release: () => Promise<void> }> };
      };
      if (navWake.wakeLock?.request) {
        wakeLockRef.current = await navWake.wakeLock.request("screen").catch(() => null);
      }

      setStage("connecting");
      setStatusNote(`Linking to Tracker Router (${cleanCode})…`);

      const pc = new RTCPeerConnection(TRACKER_RTC_CONFIG);
      pcRef.current = pc;

      const track = stream.getVideoTracks()[0];
      if (track) pc.addTrack(track, stream);

      const senderId = `trk-phone-${Math.random().toString(36).slice(2, 10)}`;
      const pendingCands: Array<{
        candidate: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
      }> = [];
      let offerPosted = false;
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const flushCands = () => {
        if (!offerPosted || pendingCands.length === 0) return;
        const batch = pendingCands.splice(0, 24);
        void fetch(signalingUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "candidate",
            roomCode: cleanCode,
            role: "sender",
            candidates: batch,
          }),
        }).catch(() => {});
      };

      pc.onicecandidate = (ev) => {
        if (!ev.candidate?.candidate) return;
        pendingCands.push({
          candidate: ev.candidate.candidate,
          sdpMid: ev.candidate.sdpMid,
          sdpMLineIndex: ev.candidate.sdpMLineIndex,
        });
        if (offerPosted && !flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            flushCands();
          }, 120);
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setStage("live");
          setStatusNote("Live on Spatial Tracker! Position phone facing you.");
          if (pollTimerRef.current) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
        } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          setStage("error");
          setStatusNote("Connection paused — tap Reconnect to resume.");
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const postRes = await fetch(signalingUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "offer",
          roomCode: cleanCode,
          senderId,
          senderLabel: track?.label || "Tracker Phone Camera",
          offerSdp: offer.sdp,
        }),
      });
      if (!postRes.ok) throw new Error("Could not reach Tracker signaling room.");
      offerPosted = true;
      flushCands();

      let answerApplied = false;
      let appliedViewerCands = 0;
      pollTimerRef.current = setInterval(() => {
        if (pc.connectionState === "connected" || pc.connectionState === "closed") {
          if (pollTimerRef.current) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          return;
        }
        void fetch(`${signalingUrl}?room=${encodeURIComponent(cleanCode)}`, { cache: "no-store" })
          .then((r) => (r.ok ? (r.json() as Promise<RoomPollResponse>) : null))
          .then(async (data) => {
            const room = data?.room;
            if (!room || room.senderId !== senderId) return;
            if (!answerApplied && room.answerSdp) {
              answerApplied = true;
              await pc.setRemoteDescription({ type: "answer", sdp: room.answerSdp });
            }
            if (answerApplied && Array.isArray(room.viewerCandidates)) {
              const fresh = room.viewerCandidates.slice(appliedViewerCands);
              appliedViewerCands = room.viewerCandidates.length;
              for (const cand of fresh) {
                await pc.addIceCandidate(cand).catch(() => {});
              }
            }
          })
          .catch(() => {});
      }, 550);
    } catch (err) {
      stopSession();
      setStage("error");
      setStatusNote(err instanceof Error ? err.message : "Camera permission denied.");
    }
  }, [roomCode, signalingUrl, stopSession]);

  return (
    <div className="relative flex min-h-[100svh] flex-col bg-[#05060a] text-white select-none">
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`fixed inset-0 h-full w-full object-cover transition-opacity duration-300 ${
          stage === "idle" || stage === "error" ? "opacity-0" : "opacity-100"
        } ${facingMode === "user" ? "-scale-x-100" : ""}`}
      />

      <header className="relative z-10 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/45 to-transparent px-4 pt-4 pb-6">
        <div className="flex items-center gap-2">
          <ScanLine size={16} className="text-emerald-300" />
          <span className="text-sm font-semibold tracking-tight">Spatial Tracker Camera</span>
        </div>
        {roomCode && (
          <span className="rounded-full border border-emerald-400/30 bg-black/60 px-2.5 py-0.5 font-mono text-xs text-emerald-200 backdrop-blur-md">
            Room {roomCode}
          </span>
        )}
      </header>

      {(stage === "idle" || stage === "error") && (
        <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 pb-10 text-center">
          <div className="w-full max-w-sm space-y-5 rounded-3xl border border-white/12 bg-[#0d111a]/95 p-6 shadow-2xl">
            <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl border border-emerald-400/30 bg-emerald-400/12 text-emerald-300">
              <Camera size={32} />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight text-white">
                {stage === "error" ? "Let’s Reconnect" : "Room Tracker Feed"}
              </h1>
              <p className="text-sm leading-relaxed text-white/70">{statusNote}</p>
            </div>

            {!cleanInitial && (
              <input
                value={roomCode}
                onChange={(e) =>
                  setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12))
                }
                placeholder="e.g. A7K9M2"
                className="w-full rounded-2xl border border-white/15 bg-black/60 px-4 py-3 text-center font-mono text-lg tracking-[0.25em] text-white uppercase outline-none focus:border-emerald-300"
              />
            )}

            <button
              type="button"
              onClick={() => void startStreaming()}
              className="flex w-full items-center justify-center gap-2.5 rounded-2xl bg-emerald-400 px-6 py-4 text-base font-bold text-slate-950 shadow-lg shadow-emerald-400/20 active:scale-[0.98]"
            >
              <Camera size={20} />
              {stage === "error" ? "Reconnect Tracker Camera" : "Start Tracker Camera"}
            </button>
          </div>
        </main>
      )}

      {(stage === "starting" || stage === "connecting") && (
        <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="rounded-3xl border border-white/15 bg-black/75 px-6 py-5 backdrop-blur-md">
            <RefreshCw size={28} className="mx-auto animate-spin text-emerald-300" />
            <div className="mt-3 text-base font-semibold">{statusNote}</div>
          </div>
        </main>
      )}

      {stage === "live" && (
        <footer className="relative z-10 mt-auto space-y-3 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pt-8 pb-7">
          <div className="flex items-center justify-center gap-2 text-xs text-emerald-300">
            <CheckCircle2 size={14} />
            <span>Live · 720p30 {facingMode === "user" ? "Front" : "Rear"} Room View</span>
          </div>
          <div className="mx-auto flex max-w-xs items-center gap-2">
            <button
              type="button"
              onClick={() => void flipLens()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-black/65 py-3 text-xs font-medium text-white backdrop-blur-md"
            >
              <SwitchCamera size={16} /> Flip Lens
            </button>
            <button
              type="button"
              onClick={stopSession}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-white/15 bg-black/65 py-3 text-xs font-medium text-white/80 backdrop-blur-md"
            >
              <X size={16} /> Stop
            </button>
          </div>
          <div className="flex items-center justify-center gap-1.5 text-[10px] text-white/40">
            <Wifi size={10} />
            <span>Peer-to-peer WebRTC · Isolated Tracker Room</span>
          </div>
        </footer>
      )}
    </div>
  );
}
