import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { decodeUint8Base64 } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface SegmentationFxState {
  coveragePct: number;
  softAlphaPct: number;
  motionEnergy: number;
  isAlphaMatte: boolean;
  hasCleanFgr: boolean;
  instanceCount: number;
  alphaHist: number[];
  lastExportSeq: number;
  exportToast: string | null;
}

export const soloSegmentationFxScenario: GymScenarioPlugin<SegmentationFxState> = {
  id: "solo-segmentation-fx",
  kind: "solo",
  dimensionId: "segmentation:alpha-fx",
  requestedSignals: ["rvmFgr"],
  title: "4× Hair-Alpha Loupe, RVM Halo-Free Foreground & Sticker Lift",
  shortTitle: "Loupe & Stickers",
  tagline: "Inspect sub-pixel soft hair alpha distribution, verify RVM decontaminated foreground RGB (fgr), measure recurrent motion energy & export PNG",
  coachingText: "Toggle RobustVideoMatting (RVM) or Apple Vision Foreground Lift to inspect 4× hair-edge alpha and halo-free cutout",
  categories: ["segmentation"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  badge: "PNG",
  hideGlobalReticle: true,
  stageTools: ["matting-backdrop", "copy-export"],
  stageLayerOverrides: { segmentation: true, mattingCutout: true },
  createState: () => ({
    coveragePct: 0,
    softAlphaPct: 0,
    motionEnergy: 0,
    isAlphaMatte: false,
    hasCleanFgr: false,
    instanceCount: 0,
    alphaHist: new Array(12).fill(0),
    lastExportSeq: 0,
    exportToast: null,
  }),
  step: (state, frame, { exportTriggerSeq, previewSource, mirrorX }) => {
    const seg = frame.segmentation;
    state.coveragePct = Math.round((seg?.coverage ?? 0) * 100);
    state.isAlphaMatte = Boolean(seg?.isAlphaMatte);
    state.hasCleanFgr = Boolean(seg?.foregroundRgbBase64);
    state.motionEnergy = seg?.motionEnergyDelta ?? 0;
    state.instanceCount = frame.instanceMasks?.instances.length ?? seg?.instanceCount ?? 0;

    if (seg?.gridBase64) {
      const bytes = decodeUint8Base64(seg.gridBase64);
      const bins = new Array(12).fill(0);
      let soft = 0;
      for (let i = 0; i < bytes.length; i++) {
        const v = bytes[i];
        if (v > 15 && v < 240) soft++;
        const b = Math.min(11, Math.floor((v / 256) * 12));
        bins[b]++;
      }
      const peak = Math.max(1, ...bins);
      state.alphaHist = bins.map((c) => c / peak);
      state.softAlphaPct =
        seg.softAlphaFraction != null
          ? Number((seg.softAlphaFraction * 100).toFixed(1))
          : Number(((soft / Math.max(1, bytes.length)) * 100).toFixed(1));
    }

    if (exportTriggerSeq && exportTriggerSeq !== state.lastExportSeq) {
      state.lastExportSeq = exportTriggerSeq;
      if (seg?.gridBase64 && typeof document !== "undefined") {
        try {
          const alphaBytes = decodeUint8Base64(seg.gridBase64);
          const buildMaskCanvas = () => {
            const mc = document.createElement("canvas");
            mc.width = seg.width;
            mc.height = seg.height;
            const mg = mc.getContext("2d");
            if (mg) {
              const md = mg.createImageData(seg.width, seg.height);
              for (let i = 0; i < seg.width * seg.height; i++) {
                md.data[i * 4] = 255;
                md.data[i * 4 + 1] = 255;
                md.data[i * 4 + 2] = 255;
                md.data[i * 4 + 3] = alphaBytes[i] ?? 0;
              }
              mg.putImageData(md, 0, 0);
            }
            return mc;
          };

          const downloadCanvas = (canvas: HTMLCanvasElement, filename: string, toast: string) => {
            const url = canvas.toDataURL("image/png");
            const aTag = document.createElement("a");
            aTag.href = url;
            aTag.download = filename;
            aTag.click();
            state.exportToast = toast;
          };

          const maskCanvas = buildMaskCanvas();

          // Tier 1: Halo-free RVM clean foreground RGB composited with smooth hair-alpha matte
          if (seg.foregroundRgbBase64 && typeof Image !== "undefined") {
            const img = new Image();
            img.onload = () => {
              try {
                const outW = Math.max(512, seg.width * 4);
                const outH = Math.max(288, seg.height * 4);
                const out = document.createElement("canvas");
                out.width = outW;
                out.height = outH;
                const g = out.getContext("2d");
                if (g) {
                  g.drawImage(img, 0, 0, outW, outH);
                  g.globalCompositeOperation = "destination-in";
                  g.drawImage(maskCanvas, 0, 0, outW, outH);
                  downloadCanvas(out, "spatial-sticker-rvm.png", "Downloaded halo-free RVM RGB PNG sticker");
                }
              } catch {
                // fallback silently
              }
            };
            img.src = `data:image/jpeg;base64,${seg.foregroundRgbBase64}`;
            state.exportToast = "Compositing halo-free RVM RGB sticker…";
          } else if (previewSource) {
            // Tier 2: Full-color live video/canvas frame composited with alpha cutout!
            const srcW =
              previewSource instanceof HTMLVideoElement
                ? previewSource.videoWidth || 640
                : previewSource.width || 640;
            const srcH =
              previewSource instanceof HTMLVideoElement
                ? previewSource.videoHeight || 360
                : previewSource.height || 360;
            const outW = Math.min(960, Math.max(320, srcW));
            const outH = Math.min(540, Math.max(180, srcH));
            const out = document.createElement("canvas");
            out.width = outW;
            out.height = outH;
            const g = out.getContext("2d");
            if (g) {
              g.save();
              if (mirrorX) {
                g.translate(outW, 0);
                g.scale(-1, 1);
              }
              g.drawImage(previewSource, 0, 0, outW, outH);
              g.restore();
              g.globalCompositeOperation = "destination-in";
              g.drawImage(maskCanvas, 0, 0, outW, outH);
              downloadCanvas(out, "spatial-sticker-cutout.png", `Downloaded full-color ${outW}×${outH} PNG sticker`);
            }
          } else {
            // Tier 3: Headless / synthetic fallback (alpha mask only)
            downloadCanvas(maskCanvas, "spatial-alpha-sticker.png", "Downloaded alpha PNG sticker");
          }
        } catch {
          state.exportToast = "PNG export ready in browser";
        }
      }
    }

    return {
      statusLine: `${state.isAlphaMatte ? "Continuous Hair Alpha" : "Binary Mask"} · Soft Edge ${state.softAlphaPct}% · ${state.hasCleanFgr ? "RVM Clean FGR ✓" : "Alpha Only"} · Motion Δ ${(state.motionEnergy * 100).toFixed(1)}% · ${state.instanceCount} inst`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const seg = frame.segmentation;

    ctx.save();
    // 1. 4× Hair-Edge Alpha Loupe (top-right, centered around top-center head/hair band)
    if (seg?.gridBase64 && seg.width > 8 && seg.height > 8) {
      const bytes = decodeUint8Base64(seg.gridBase64);
      const cropW = 24;
      const cropH = 18;
      const sx0 = Math.max(0, Math.floor(seg.width * 0.5 - cropW * 0.5));
      const sy0 = Math.max(0, Math.floor(seg.height * 0.2 - cropH * 0.4));
      const loupeW = 168;
      const loupeH = 126;
      const ox = w - loupeW - 18;
      const oy = 48;

      ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
      ctx.strokeStyle = "rgba(52, 211, 153, 0.55)";
      fillRoundRect(ctx, ox - 8, oy - 8, loupeW + 16, loupeH + 34, 12);
      strokeRoundRect(ctx, ox - 8, oy - 8, loupeW + 16, loupeH + 34, 12);

      const cw = loupeW / cropW;
      const ch = loupeH / cropH;
      for (let y = 0; y < cropH; y++) {
        for (let x = 0; x < cropW; x++) {
          const v = bytes[(sy0 + y) * seg.width + (sx0 + x)] ?? 0;
          // Colorize soft hair transition pixels (15..240) in glowing cyan-emerald!
          if (v > 15 && v < 240) {
            ctx.fillStyle = `rgb(34, ${Math.min(255, 120 + Math.round(v * 0.5))}, 238)`;
          } else {
            ctx.fillStyle = `rgb(${v},${v},${v})`;
          }
          ctx.fillRect(ox + x * cw, oy + y * ch, cw + 0.4, ch + 0.4);
        }
      }
      ctx.fillStyle = "#6ee7b7";
      ctx.font = "700 9px ui-monospace, monospace";
      ctx.fillText(`4× HAIR ALPHA LOUPE · SOFT ${state.softAlphaPct}%`, ox, oy + loupeH + 16);
    }

    // 2. Alpha Matte Histogram + RVM Clean FGR Status (bottom-left)
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(192, 132, 252, 0.4)";
    fillRoundRect(ctx, 16, h - 122, 290, 106, 12);
    strokeRoundRect(ctx, 16, h - 122, 290, 106, 12);

    ctx.fillStyle = "#e9d5ff";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `MATTE QUALITY · ${state.isAlphaMatte ? "SUB-PIXEL ALPHA" : "BINARY CUTOUT"} · ${state.coveragePct}% FG`,
      26,
      h - 100,
    );

    // 12-bin alpha distribution histogram (highlight soft edge middle bins in cyan)
    const hx = 26;
    const hy = h - 54;
    const hw = 266;
    const hh = 36;
    const bw = hw / 12;
    for (let i = 0; i < 12; i++) {
      const val = state.alphaHist[i] ?? 0;
      const barH = Math.max(2, val * hh);
      ctx.fillStyle = i === 0 ? "#475569" : i === 11 ? "#34d399" : "#22d3ee";
      ctx.fillRect(hx + i * bw + 2, hy - barH, bw - 4, barH);
    }
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `CLEAN FGR: ${state.hasCleanFgr ? "ACTIVE (halo-free)" : "N/A (switch to RVM)"} · Δ ${(state.motionEnergy * 100).toFixed(1)}%`,
      26,
      h - 36,
    );
    ctx.fillText(state.exportToast ?? "Click Copy / Export above to download alpha sticker PNG", 26, h - 22);
    ctx.restore();
  },
};
