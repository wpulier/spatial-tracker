import { renderTrackerQrDataUri } from "./qr-svg";

export const TRACKER_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    { urls: ["stun:stun.cloudflare.com:3478"] },
  ],
  iceCandidatePoolSize: 4,
};

export const TRACKER_QR_SESSION_KEY = "spatial_tracker_qr_room_v1";

export type TrackerPhoneQrState = "idle" | "waiting" | "connecting" | "live" | "error";

export interface TrackerPhoneQrSnapshot {
  roomCode: string | null;
  joinUrl: string | null;
  qrSvgUri: string | null;
  state: TrackerPhoneQrState;
  label: string | null;
  error: string | null;
  stream: MediaStream | null;
}

interface SignalCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

/**
 * Self-contained WebRTC Phone QR receiver using an injected signalingUrl so
 * @spatial-tracker/sdk stays 100% decoupled from any host app's routes.
 */
export class TrackerPhoneQrReceiver {
  private pc: RTCPeerConnection | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private stream: MediaStream | null = null;
  private roomCode: string | null = null;
  private handledOfferKey: string | null = null;
  private appliedSenderCands = 0;
  private disposed = false;
  private startSeq = 0;
  private startAbort: AbortController | null = null;

  constructor(
    private readonly signalingUrl: string,
    private readonly phoneJoinPath: string,
    private readonly onUpdate: (snap: TrackerPhoneQrSnapshot) => void,
  ) {}

  private emit(patch: Partial<TrackerPhoneQrSnapshot>): void {
    if (this.disposed) return;
    this.onUpdate({
      roomCode: this.roomCode,
      joinUrl: patch.joinUrl ?? null,
      qrSvgUri: patch.qrSvgUri ?? null,
      state: patch.state ?? "idle",
      label: patch.label ?? null,
      error: patch.error ?? null,
      stream: this.stream,
    });
  }

  async start(forceNew = false): Promise<string | null> {
    if (typeof window === "undefined" || this.disposed) return null;
    this.stop(forceNew);
    const mySeq = ++this.startSeq;
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    this.startAbort = ac;

    let savedCode: string | undefined;
    if (!forceNew) {
      try {
        savedCode = window.sessionStorage.getItem(TRACKER_QR_SESSION_KEY) || undefined;
      } catch {
        // ignore storage errors
      }
    }

    this.emit({ state: "waiting", error: null });

    try {
      const res = await fetch(this.signalingUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", roomCode: savedCode }),
        signal: ac?.signal,
      });
      if (this.disposed || mySeq !== this.startSeq) return null;
      const body = (await res.json()) as { ok?: boolean; room?: { roomCode: string } };
      if (this.disposed || mySeq !== this.startSeq) return null;
      const code = body.room?.roomCode;
      if (!res.ok || !code) {
        throw new Error("Could not create tracker phone room.");
      }

      try {
        window.sessionStorage.setItem(TRACKER_QR_SESSION_KEY, code);
      } catch {
        // ignore
      }

      const baseJoin = /^https?:\/\//i.test(this.phoneJoinPath)
        ? this.phoneJoinPath
        : `${window.location.origin}${this.phoneJoinPath}`;
      const sep = baseJoin.includes("?") ? "&" : "?";
      const joinUrl = `${baseJoin}${sep}r=${encodeURIComponent(code)}`;
      let qrSvgUri: string | null = null;
      try {
        qrSvgUri = renderTrackerQrDataUri(joinUrl, 4);
      } catch {
        qrSvgUri = null;
      }

      if (this.disposed || mySeq !== this.startSeq) return null;
      this.roomCode = code;
      this.emit({ state: "waiting", joinUrl, qrSvgUri, error: null });

      const pollRoom = async () => {
        if (this.disposed || mySeq !== this.startSeq || this.roomCode !== code) return;
        try {
          const r = await fetch(`${this.signalingUrl}?room=${encodeURIComponent(code)}`, {
            cache: "no-store",
            signal: ac?.signal,
          });
          if (!r.ok || this.disposed || mySeq !== this.startSeq || this.roomCode !== code) return;
          const data = (await r.json()) as {
            room?: {
              senderId: string | null;
              senderLabel: string | null;
              offerSdp: string | null;
              senderCandidates: SignalCandidate[];
            };
          };
          if (this.disposed || mySeq !== this.startSeq || this.roomCode !== code) return;
          const room = data.room;
          if (!room || !room.offerSdp || !room.senderId) return;

          const offerKey = `${room.senderId}:${room.offerSdp.length}`;
          if (this.handledOfferKey !== offerKey) {
            this.handledOfferKey = offerKey;
            this.appliedSenderCands = 0;
            try {
              this.pc?.close();
            } catch {
              // ignore
            }
            const senderLabel = room.senderLabel || "Tracker Phone";
            this.emit({ state: "connecting", joinUrl, qrSvgUri, label: senderLabel });

            const pc = new RTCPeerConnection(TRACKER_RTC_CONFIG);
            this.pc = pc;

            const pendingViewerCands: SignalCandidate[] = [];
            let answerPosted = false;
            let flushTimer: ReturnType<typeof setTimeout> | null = null;

            const flushViewerCands = () => {
              if (this.disposed || mySeq !== this.startSeq) return;
              if (!answerPosted || pendingViewerCands.length === 0) return;
              const batch = pendingViewerCands.splice(0, 24);
              void fetch(this.signalingUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "candidate",
                  roomCode: code,
                  role: "viewer",
                  candidates: batch,
                }),
              }).catch(() => {});
            };

            pc.onicecandidate = (ev) => {
              if (this.disposed || mySeq !== this.startSeq || !ev.candidate?.candidate) return;
              pendingViewerCands.push({
                candidate: ev.candidate.candidate,
                sdpMid: ev.candidate.sdpMid,
                sdpMLineIndex: ev.candidate.sdpMLineIndex,
              });
              if (answerPosted && !flushTimer) {
                flushTimer = setTimeout(() => {
                  flushTimer = null;
                  flushViewerCands();
                }, 120);
              }
            };

            pc.ontrack = (ev) => {
              const nextStream = ev.streams[0] ?? new MediaStream([ev.track]);
              if (this.disposed || mySeq !== this.startSeq) {
                for (const track of nextStream.getTracks()) track.stop();
                return;
              }
              this.stream = nextStream;
              this.emit({ state: "live", joinUrl, qrSvgUri, label: senderLabel, error: null });
            };

            pc.onconnectionstatechange = () => {
              if (this.disposed || mySeq !== this.startSeq || this.pc !== pc) return;
              if (pc.connectionState === "connected") {
                if (this.pollTimer) {
                  clearInterval(this.pollTimer);
                  this.pollTimer = null;
                }
                this.emit({ state: "live", joinUrl, qrSvgUri, label: senderLabel });
              } else if (
                pc.connectionState === "disconnected" ||
                pc.connectionState === "failed" ||
                pc.connectionState === "closed"
              ) {
                this.stream = null;
                this.handledOfferKey = null;
                this.emit({ state: "waiting", joinUrl, qrSvgUri, label: null });
                if (!this.pollTimer && !this.disposed && mySeq === this.startSeq && this.roomCode === code) {
                  this.pollTimer = setInterval(() => void pollRoom(), 750);
                }
              }
            };

            await pc.setRemoteDescription({ type: "offer", sdp: room.offerSdp });
            if (this.disposed || mySeq !== this.startSeq || this.pc !== pc) {
              pc.close();
              return;
            }
            const answer = await pc.createAnswer();
            if (this.disposed || mySeq !== this.startSeq || this.pc !== pc) {
              pc.close();
              return;
            }
            await pc.setLocalDescription(answer);
            if (this.disposed || mySeq !== this.startSeq || this.pc !== pc) {
              pc.close();
              return;
            }

            await fetch(this.signalingUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "answer",
                roomCode: code,
                senderId: room.senderId,
                answerSdp: answer.sdp,
              }),
              signal: ac?.signal,
            });
            if (this.disposed || mySeq !== this.startSeq) return;
            answerPosted = true;
            flushViewerCands();
          }

          if (this.pc && this.pc.remoteDescription && Array.isArray(room.senderCandidates)) {
            const fresh = room.senderCandidates.slice(this.appliedSenderCands);
            this.appliedSenderCands = room.senderCandidates.length;
            for (const cand of fresh) {
              if (this.disposed || mySeq !== this.startSeq) return;
              await this.pc.addIceCandidate(cand).catch(() => {});
            }
          }
        } catch {
          // transient polling hiccup
        }
      };

      if (this.disposed || mySeq !== this.startSeq) return null;
      this.pollTimer = setInterval(() => void pollRoom(), 750);
      void pollRoom();
      return code;
    } catch (err) {
      if (this.disposed || mySeq !== this.startSeq) return null;
      this.emit({
        state: "error",
        error: err instanceof Error ? err.message : "Could not initialize Tracker QR room.",
      });
      return null;
    }
  }

  stop(clearRoom = false): void {
    this.startSeq += 1;
    this.startAbort?.abort();
    this.startAbort = null;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.handledOfferKey = null;
    this.appliedSenderCands = 0;

    if (clearRoom) {
      const old = this.roomCode;
      this.roomCode = null;
      if (old) {
        void fetch(this.signalingUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reset", roomCode: old }),
        }).catch(() => {});
      }
      this.emit({ state: "idle", joinUrl: null, qrSvgUri: null, label: null, error: null });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop(false);
  }
}
