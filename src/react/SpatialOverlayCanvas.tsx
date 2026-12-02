"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import type { SpatialStreamChannel } from "../channel";
import { getOverlayRenderers } from "../core/registry";
import type { SpatialFrame, SpatialLayerVisibility } from "../protocol";
import { ensureDefaultOverlaysRegistered } from "./overlays";

export interface SpatialOverlayCaptureRefs {
  videoEl: HTMLVideoElement | null;
  mjpegImgEl: HTMLImageElement | null;
  overlayCanvasEl: HTMLCanvasElement | null;
}

export interface SpatialOverlayCanvasProps {
  channel: SpatialStreamChannel;
  videoStream: MediaStream | null;
  mjpegUrl: string | null;
  /** Optional handler when the live MJPEG <img> encounters a network/stream error (triggers auto-heal refresh) */
  onMjpegError?: () => void;
  /** Optional headless <video> or <canvas> element for Pre-Recorded Footage / Demo Scenarios */
  previewSource?: HTMLVideoElement | HTMLCanvasElement | null;
  layers: SpatialLayerVisibility;
  mirrorX: boolean;
  compact?: boolean;
  /** Interactive Split-Wipe A|B visual comparison divider (0.08..0.92) */
  splitWipeEnabled?: boolean;
  splitWipeX?: number;
  onChangeSplitWipeX?: (nextX: number) => void;
  /** Optional Studio-only ref bridge for synchronized Raw + Overlay session recording */
  captureRefs?: MutableRefObject<SpatialOverlayCaptureRefs | null>;
  className?: string;
}

/**
 * Zero-React-re-render 60fps pluggable multi-layer perception canvas.
 * Subscribes directly to `SpatialStreamChannel` and executes all registered
 * `OverlayRendererPlugin`s (built-in 12 domains + any custom category plugins) sorted by `zOrder`.
 */
export function SpatialOverlayCanvas({
  channel,
  videoStream,
  mjpegUrl,
  onMjpegError,
  previewSource = null,
  layers,
  mirrorX,
  compact = false,
  splitWipeEnabled = false,
  splitWipeX = 0.5,
  onChangeSplitWipeX,
  captureRefs,
  className = "",
}: SpatialOverlayCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mjpegImgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layersRef = useRef(layers);
  const compactRef = useRef(compact);
  const mirrorRef = useRef(mirrorX);
  const previewSourceRef = useRef<HTMLVideoElement | HTMLCanvasElement | null>(previewSource);
  const splitWipeRef = useRef({ enabled: splitWipeEnabled, x: splitWipeX });

  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);

  useEffect(() => {
    compactRef.current = compact;
  }, [compact]);

  useEffect(() => {
    mirrorRef.current = mirrorX;
  }, [mirrorX]);

  useEffect(() => {
    previewSourceRef.current = previewSource;
  }, [previewSource]);

  useEffect(() => {
    splitWipeRef.current = { enabled: splitWipeEnabled, x: splitWipeX };
  }, [splitWipeEnabled, splitWipeX]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (videoStream) {
      if (video.srcObject !== videoStream) {
        video.srcObject = videoStream;
      }
      void video.play().catch(() => {});
    } else if (video.srcObject) {
      video.srcObject = null;
    }
  }, [videoStream]);

  useEffect(() => {
    ensureDefaultOverlaysRegistered();
    const canvas = canvasRef.current;
    if (!canvas || typeof document === "undefined") return;
    const offscreen = document.createElement("canvas");

    const drawFrame = (frame: SpatialFrame) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(rect.width * dpr);
      const ph = Math.round(rect.height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const w = rect.width;
      const h = rect.height;
      const vis = layersRef.current;
      const isCompact = compactRef.current;
      const wipe = splitWipeRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Draw pre-recorded <video> or procedural <canvas> backdrop when active & camera layer enabled
      const pSrc = previewSourceRef.current;
      let drewPreviewBackdrop = false;
      if (vis.camera && pSrc) {
        const sw = pSrc instanceof HTMLVideoElement ? pSrc.videoWidth : pSrc.width;
        const sh = pSrc instanceof HTMLVideoElement ? pSrc.videoHeight : pSrc.height;
        const srcReady = pSrc instanceof HTMLVideoElement ? pSrc.readyState >= 2 && sw > 0 : sw > 0 && sh > 0;
        if (srcReady && sw > 0 && sh > 0) {
          const scale = Math.max(w / sw, h / sh);
          const dw = sw * scale;
          const dh = sh * scale;
          const dx = (w - dw) * 0.5;
          const dy = (h - dh) * 0.5;
          ctx.save();
          if (mirrorRef.current && pSrc instanceof HTMLVideoElement) {
            ctx.translate(w, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(pSrc, dx, dy, dw, dh);
          ctx.restore();
          drewPreviewBackdrop = true;
        }
      }

      // Subtle architectural grid backdrop when camera layer is hidden or synthetic
      if (
        !drewPreviewBackdrop &&
        (!vis.camera || frame.source.kind === "synthetic" || frame.source.kind === "backend-stream")
      ) {
        ctx.fillStyle = "rgba(6, 8, 13, 0.92)";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
        ctx.lineWidth = 1;
        const step = isCompact ? 28 : 44;
        ctx.beginPath();
        for (let gx = step; gx < w; gx += step) {
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, h);
        }
        for (let gy = step; gy < h; gy += step) {
          ctx.moveTo(0, gy);
          ctx.lineTo(w, gy);
        }
        ctx.stroke();
      }

      // Compute exact CSS `object-cover` destination rect so full-frame grids (depth, masks, edges)
      // stay pixel-locked to the live `<video>` / `<img>` / previewSource on ultra-wide or tall viewports.
      const videoEl = videoRef.current;
      let coverSrcW = 0;
      let coverSrcH = 0;
      if (vis.camera) {
        if (pSrc) {
          coverSrcW = pSrc instanceof HTMLVideoElement ? pSrc.videoWidth : pSrc.width;
          coverSrcH = pSrc instanceof HTMLVideoElement ? pSrc.videoHeight : pSrc.height;
        } else if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          coverSrcW = videoEl.videoWidth;
          coverSrcH = videoEl.videoHeight;
        } else if (frame.source.kind !== "synthetic" && frame.source.width > 0 && frame.source.height > 0) {
          coverSrcW = frame.source.width;
          coverSrcH = frame.source.height;
        }
      }
      const coverRect =
        coverSrcW > 0 && coverSrcH > 0
          ? (() => {
              const scale = Math.max(w / coverSrcW, h / coverSrcH);
              const dw = coverSrcW * scale;
              const dh = coverSrcH * scale;
              return { x: (w - dw) * 0.5, y: (h - dh) * 0.5, width: dw, height: dh };
            })()
          : { x: 0, y: 0, width: w, height: h };

      // Execute all registered overlay renderer plugins in zOrder
      const drawCtx = {
        ctx,
        offscreen,
        frame,
        layers: vis,
        width: w,
        height: h,
        compact: isCompact,
        splitWipe: wipe,
        coverRect,
      };
      for (const plugin of getOverlayRenderers()) {
        if (plugin.isVisible(vis, frame)) {
          plugin.draw(drawCtx);
        }
      }

      ctx.restore();
    };

    const unsub = channel.subscribe(drawFrame);
    drawFrame(channel.getLatestFrame());
    return unsub;
  }, [channel]);

  const showVideo = layers.camera && Boolean(videoStream) && !previewSource;
  const showMjpeg = layers.camera && !videoStream && !previewSource && Boolean(mjpegUrl);
  const hasExplicitPosition = /\b(absolute|fixed|sticky)\b/.test(className);

  useEffect(() => {
    if (!captureRefs) return;
    captureRefs.current = {
      videoEl: videoRef.current,
      mjpegImgEl: showMjpeg ? mjpegImgRef.current : null,
      overlayCanvasEl: canvasRef.current,
    };
    return () => {
      if (captureRefs.current?.overlayCanvasEl === canvasRef.current) {
        captureRefs.current = null;
      }
    };
  }, [captureRefs, showMjpeg, showVideo]);

  return (
    <div
      ref={containerRef}
      className={`${hasExplicitPosition ? "" : "relative "}overflow-hidden bg-[#06070A] ${className}`}
    >
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
          showVideo ? "opacity-100" : "opacity-0 pointer-events-none"
        } ${mirrorX ? "-scale-x-100" : ""}`}
      />
      {showMjpeg && mjpegUrl && (
        <img
          ref={mjpegImgRef}
          src={mjpegUrl}
          onError={onMjpegError}
          alt="Spatial Tracker live Blackmagic feed"
          crossOrigin="anonymous"
          className={`absolute inset-0 h-full w-full object-cover ${mirrorX ? "-scale-x-100" : ""}`}
        />
      )}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      {splitWipeEnabled && !compact && onChangeSplitWipeX && (
        <input
          type="range"
          aria-label="Split-Wipe A|B comparison slider"
          min={0.08}
          max={0.92}
          step={0.01}
          value={splitWipeX}
          onChange={(e) => onChangeSplitWipeX(Number(e.target.value))}
          className="absolute bottom-2 left-1/2 z-20 w-44 -translate-x-1/2 cursor-ew-resize accent-sky-400 opacity-85 hover:opacity-100"
        />
      )}
    </div>
  );
}
