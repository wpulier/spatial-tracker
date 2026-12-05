"use client";

import { useEffect, useRef, useState } from "react";
import {
  computeRelativeDepthAnchor,
  SpatialGpuPipeline,
  type DepthOcclusionLight,
  type ReliefColorMode,
  type ReliefRenderMode,
} from "../gpu";
import type { SpatialStreamChannel } from "../channel";
import type { SpatialFrame } from "../protocol";
import {
  VideoFrameSyncBuffer,
  type VideoSyncAnchorPolicy,
  type VideoSyncMode,
} from "../runtime/video-sync-buffer";

export type StudioGpuStageKind = "relight-ar" | "depth-relief" | "flow-particles";

/**
 * Studio-only scenario -> GPU stage mapping.
 * Kept strictly in `src/react/` (Studio layer) so `GymScenarioPlugin` and `@spatial-tracker/sdk`
 * core remain 100% decoupled from Studio stage rendering choices.
 */
export function resolveStudioGpuStageKind(scenarioId: string): StudioGpuStageKind | null {
  switch (scenarioId) {
    case "stack-relight-ar":
      return "relight-ar";
    case "solo-scene3d-relief":
      return "depth-relief";
    case "solo-motion-physics":
      return "flow-particles";
    default:
      return null;
  }
}

export interface GpuScenarioStageProps {
  kind: StudioGpuStageKind;
  channel: SpatialStreamChannel;
  previewSource: HTMLVideoElement | HTMLCanvasElement | null;
  mirrorX: boolean;
  wireframe?: boolean;
  orbitYawRef?: { current: number };
  orbitPitchRef?: { current: number };
  /** Called if WebGL2 cannot initialize so ValidationHeroStage falls back cleanly to Canvas2D */
  onUnavailable?: () => void;
  className?: string;
}

export function GpuScenarioStage({
  kind,
  channel,
  previewSource,
  mirrorX,
  wireframe = false,
  orbitYawRef,
  orbitPitchRef,
  onUnavailable,
  className = "",
}: GpuScenarioStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipelineRef = useRef<SpatialGpuPipeline | null>(null);
  const syncBufRef = useRef<VideoFrameSyncBuffer | null>(null);
  const previewRef = useRef(previewSource);
  const mirrorRef = useRef(mirrorX);
  const wireframeRef = useRef(wireframe);
  const kindRef = useRef(kind);
  const [reliefColorMode, setReliefColorMode] = useState<ReliefColorMode>("rgb");
  const reliefColorRef = useRef<ReliefColorMode>("rgb");
  const [reliefPoints, setReliefPoints] = useState(false);
  const reliefPointsRef = useRef(false);
  const [syncMode, setSyncMode] = useState<VideoSyncMode>("lowest-latency");
  const syncModeRef = useRef<VideoSyncMode>("lowest-latency");
  const [statusBadge, setStatusBadge] = useState<string>("WebGL2 GPU");

  useEffect(() => {
    previewRef.current = previewSource;
  }, [previewSource]);

  useEffect(() => {
    mirrorRef.current = mirrorX;
  }, [mirrorX]);

  useEffect(() => {
    wireframeRef.current = wireframe;
  }, [wireframe]);

  useEffect(() => {
    kindRef.current = kind;
  }, [kind]);

  useEffect(() => {
    reliefColorRef.current = reliefColorMode;
  }, [reliefColorMode]);

  useEffect(() => {
    reliefPointsRef.current = reliefPoints;
  }, [reliefPoints]);

  useEffect(() => {
    syncModeRef.current = syncMode;
  }, [syncMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let pipeline: SpatialGpuPipeline;
    try {
      pipeline = new SpatialGpuPipeline(canvas, {
        antialias: true,
        particleCount: 65536,
        reliefGrid: [256, 144],
      });
    } catch {
      onUnavailable?.();
      return;
    }
    pipelineRef.current = pipeline;

    const anchorPolicy: VideoSyncAnchorPolicy = {
      kind: "modality",
      modality: kind === "flow-particles" ? "motion" : "depth",
    };
    const syncBuffer = new VideoFrameSyncBuffer({
      maxFrames: 12,
      maxDelayMs: 90,
      anchorPolicy,
    });
    syncBufRef.current = syncBuffer;

    let rafId = 0;
    let lastTs = performance.now();
    let lastBadgeTs = 0;
    let latestFrame: SpatialFrame = channel.getLatestFrame();
    let lastCapturedFrameId = -1;

    // Demand-driven signal: subscribing tells FramePipeline to request high-res STFD/1 binary planes
    // (`Accept: application/x-stfd` + `fieldProfile: "gpu-hq"` + `:8771/?channel=fields`).
    const unsubBank = channel.getFieldBank?.().subscribe(() => {});

    const unsub = channel.subscribe((frame) => {
      latestFrame = frame;
      const src = previewRef.current;
      const fid = frame.timing?.sourceFrameId;
      if (
        syncModeRef.current === "frame-locked" &&
        typeof fid === "number" &&
        fid > 0 &&
        fid !== lastCapturedFrameId &&
        src &&
        (src instanceof HTMLCanvasElement || (src instanceof HTMLVideoElement && src.readyState >= 2))
      ) {
        lastCapturedFrameId = fid;
        syncBuffer.push(src, fid, performance.now());
      }
    });

    const renderLoop = (now: number) => {
      rafId = window.requestAnimationFrame(renderLoop);
      if (!pipeline.isReady()) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      pipeline.resize(rect.width, rect.height);

      const dtSec = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;

      const frame = latestFrame;
      const bank = channel.getFieldBank?.() ?? null;
      const src = previewRef.current;

      // Resolve frame-locked video source if active & available; otherwise live preview element
      let videoSource: { source: TexImageSource; width: number; height: number } | null = null;
      const activeAnchorPolicy: VideoSyncAnchorPolicy = {
        kind: "modality",
        modality: kindRef.current === "flow-particles" ? "motion" : "depth",
      };
      const resolved = syncBuffer.resolve(frame.timing, {
        mode: syncModeRef.current,
        anchorPolicy: activeAnchorPolicy,
        nowMs: now,
      });
      if (resolved) {
        videoSource = {
          source: resolved.surface as TexImageSource,
          width: resolved.width,
          height: resolved.height,
        };
      } else if (src instanceof HTMLVideoElement && src.readyState >= 2 && src.videoWidth > 0) {
        videoSource = { source: src, width: src.videoWidth, height: src.videoHeight };
      } else if (src instanceof HTMLCanvasElement && src.width > 0 && src.height > 0) {
        videoSource = { source: src, width: src.width, height: src.height };
      }

      pipeline.syncInputs(bank, frame, videoSource);

      const activeKind = kindRef.current;
      if (activeKind === "relight-ar") {
        const depthEntry = bank?.get("depth") ?? null;
        const calibration = computeRelativeDepthAnchor(frame, depthEntry);
        const t = now * 0.001;
        const ptr = frame.controls.pointer;
        const handLightX = ptr ? ptr.x : 0.5 + Math.cos(t * 0.9) * 0.28;
        const handLightY = ptr ? ptr.y : 0.42 + Math.sin(t * 1.1) * 0.16;
        // Orbiting light moves smoothly in front of & behind the subject torso depth!
        const orbitZ = calibration.anchorVirtualDepth + Math.sin(t * 0.85) * 0.65;
        const lights: DepthOcclusionLight[] = [
          {
            pos: [handLightX, handLightY, Math.max(0.45, calibration.anchorVirtualDepth - 0.35)],
            color: [1.0, 0.78, 0.42],
            intensity: 1.25,
          },
          {
            pos: [0.5 + Math.cos(t * 0.85) * 0.32, 0.48 + Math.sin(t * 0.6) * 0.12, orbitZ],
            color: [0.32, 0.76, 1.0],
            intensity: 1.15,
          },
        ];
        pipeline.renderDepthOcclusion({
          mirrorCamera: mirrorRef.current,
          calibration,
          lights,
          ambient: 0.62,
          occlusionSoftnessM: 0.14,
        });
      } else if (activeKind === "depth-relief") {
        const renderMode: ReliefRenderMode = reliefPointsRef.current
          ? "points"
          : wireframeRef.current
            ? "wireframe"
            : "solid";
        const yawDeg = orbitYawRef?.current ?? 16;
        const pitchDeg = orbitPitchRef?.current ?? -8;
        pipeline.renderDepthRelief({
          mirrorCamera: mirrorRef.current,
          renderMode,
          colorMode: reliefColorRef.current,
          yawRad: (yawDeg * Math.PI) / 180,
          pitchRad: (pitchDeg * Math.PI) / 180,
          distance: 2.35,
          extrusion: 0.95,
          maxEdgeJump: 0.14,
        });
      } else if (activeKind === "flow-particles") {
        pipeline.stepAndRenderFlowParticles({
          showCameraBackdrop: true,
          backdropAlpha: 0.34,
          mirrorCamera: mirrorRef.current,
          dtSec,
          flowGain: 1.9,
          drag: 0.935,
          trailDecay: 0.91,
          pointSize: 2.2,
        });
      }

      if (now - lastBadgeTs > 350) {
        lastBadgeTs = now;
        const depthSlot = pipeline.textures.get("depth");
        const flowSlot = pipeline.textures.get("flow");
        if (activeKind === "relight-ar") {
          const fmt = depthSlot ? `${depthSlot.width}×${depthSlot.height} ${depthSlot.format}` : "no depth";
          const effMode = resolved?.effectiveMode ?? syncModeRef.current;
          setStatusBadge(`WebGL2 Relight · ${fmt} · ${effMode}`);
        } else if (activeKind === "depth-relief") {
          const fmt = depthSlot ? `${depthSlot.width}×${depthSlot.height} ${depthSlot.format}` : "fallback";
          setStatusBadge(`WebGL2 36k Relief · ${fmt}`);
        } else {
          const fmt = flowSlot ? `${flowSlot.width}×${flowSlot.height} ${flowSlot.format}` : "ambient";
          setStatusBadge(`WebGL2 65k Particles · ${fmt}`);
        }
      }
    };

    rafId = window.requestAnimationFrame(renderLoop);

    return () => {
      window.cancelAnimationFrame(rafId);
      unsub();
      unsubBank?.();
      syncBuffer.dispose();
      syncBufRef.current = null;
      pipeline.dispose();
      pipelineRef.current = null;
    };
  }, [channel, kind, onUnavailable, orbitPitchRef, orbitYawRef]);

  return (
    <div className={`relative h-full w-full ${className}`}>
      <canvas ref={canvasRef} className="h-full w-full" />
      <div className="pointer-events-auto absolute bottom-2.5 left-3 z-20 flex flex-wrap items-center gap-1.5">
        <span className="rounded-full border border-emerald-400/35 bg-[#1d1d1d]/84 px-2.5 py-0.5 font-mono text-[9.5px] text-emerald-200 backdrop-blur-md">
          {statusBadge}
        </span>
        <button
          type="button"
          onClick={() =>
            setSyncMode((m) => (m === "frame-locked" ? "lowest-latency" : "frame-locked"))
          }
          className="rounded-full border border-white/15 bg-[#1d1d1d]/84 px-2 py-0.5 font-mono text-[9.5px] text-white/75 transition hover:border-white/30 hover:text-white"
          title="Toggle Frame-Locked vs Lowest-Latency video sync"
        >
          Sync: {syncMode === "frame-locked" ? "Locked" : "Low-Lat"}
        </button>
        {kind === "depth-relief" && (
          <>
            <button
              type="button"
              onClick={() =>
                setReliefColorMode((c) => (c === "rgb" ? "normals" : c === "normals" ? "depth" : "rgb"))
              }
              className="rounded-full border border-white/15 bg-[#1d1d1d]/84 px-2 py-0.5 font-mono text-[9.5px] text-white/75 transition hover:border-white/30 hover:text-white"
            >
              Shade: {reliefColorMode}
            </button>
            <button
              type="button"
              onClick={() => setReliefPoints((v) => !v)}
              className={`rounded-full border px-2 py-0.5 font-mono text-[9.5px] transition ${
                reliefPoints
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-100"
                  : "border-white/15 bg-[#1d1d1d]/84 text-white/75 hover:text-white"
              }`}
            >
              {reliefPoints ? "Points" : "Mesh"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
