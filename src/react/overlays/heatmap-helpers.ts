import type { OverlayCoverRect } from "../../core/plugin-types";
import { decodeUint8Base64, type SpatialInstanceMaskSet } from "../../protocol";

/**
 * Resolves the active CSS `object-cover` destination rectangle, falling back to
 * the full canvas `(0, 0, width, height)` when no camera aspect crop is active.
 */
export function resolveCoverRect(
  coverRect: OverlayCoverRect | undefined,
  width: number,
  height: number,
): OverlayCoverRect {
  return coverRect ?? { x: 0, y: 0, width, height };
}

/**
 * Computes the exact CSS `object-cover` draw rectangle for a source image/video
 * inside a stage viewport so every camera-space overlay stays pixel-locked at
 * any aspect ratio.
 */
export function computeCoverRect(
  stageWidth: number,
  stageHeight: number,
  sourceWidth: number,
  sourceHeight: number,
): OverlayCoverRect {
  if (sourceWidth > 0 && sourceHeight > 0 && stageWidth > 0 && stageHeight > 0) {
    const scale = Math.max(stageWidth / sourceWidth, stageHeight / sourceHeight);
    const dw = sourceWidth * scale;
    const dh = sourceHeight * scale;
    return { x: (stageWidth - dw) * 0.5, y: (stageHeight - dh) * 0.5, width: dw, height: dh };
  }
  return { x: 0, y: 0, width: stageWidth, height: stageHeight };
}

export const INSTANCE_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [52, 211, 153],  // emerald
  [56, 189, 248],  // sky
  [192, 132, 252], // violet
  [251, 191, 36],  // amber
  [251, 113, 133], // rose
  [45, 212, 191],  // teal
];

// Perceptually uniform Plasma/Inferno-inspired 256-entry RGB LUT:
// Far room (deep indigo) -> mid-back (violet) -> body/torso (vivid magenta-rose) -> closer arm (orange) -> hand (bright gold-yellow)
const DEPTH_LUT = (() => {
  const stops: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.0, 13, 8, 135],
    [0.22, 86, 10, 166],
    [0.45, 184, 50, 137],
    [0.68, 242, 126, 72],
    [0.88, 252, 206, 37],
    [1.0, 252, 251, 158],
  ];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const f = s1[0] > s0[0] ? (t - s0[0]) / (s1[0] - s0[0]) : 0;
    lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
  }
  return lut;
})();

export function drawHeatmapGrid(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement,
  b64: string,
  gw: number,
  gh: number,
  w: number,
  h: number,
  palette: "depth" | "edges" | "seg" | "cutout" | "bodyparts",
  alpha: number,
  destRect?: OverlayCoverRect,
): void {
  const bytes = decodeUint8Base64(b64);
  if (bytes.length < gw * gh) return;
  if (offscreen.width !== gw || offscreen.height !== gh) {
    offscreen.width = gw;
    offscreen.height = gh;
  }
  const octx = offscreen.getContext("2d");
  if (!octx) return;
  const img = octx.createImageData(gw, gh);
  const dst = img.data;

  for (let i = 0; i < gw * gh; i++) {
    const v = bytes[i];
    const p = i * 4;
    if (palette === "edges") {
      if (v < 24) {
        dst[p + 3] = 0;
      } else {
        dst[p] = 56;
        dst[p + 1] = 224;
        dst[p + 2] = 248;
        dst[p + 3] = Math.min(255, Math.round(v * alpha * 1.15));
      }
    } else if (palette === "seg") {
      if (v < 36) {
        dst[p + 3] = 0;
      } else {
        dst[p] = 167;
        dst[p + 1] = 139;
        dst[p + 2] = 250;
        dst[p + 3] = Math.round((v / 255) * 145 * alpha);
      }
    } else if (palette === "cutout") {
      const bgAlpha = Math.round(((255 - v) / 255) * 238);
      const gx = i % gw;
      const gy = (i - gx) / gw;
      const checker = ((gx >> 1) + (gy >> 1)) % 2 === 0 ? 18 : 28;
      dst[p] = checker;
      dst[p + 1] = checker + 3;
      dst[p + 2] = checker + 9;
      dst[p + 3] = bgAlpha;
    } else if (palette === "bodyparts") {
      if (v === 0) {
        dst[p + 3] = 0;
      } else {
        const hueIdx = (v * 53) % 360;
        const c = INSTANCE_PALETTE[v % INSTANCE_PALETTE.length];
        dst[p] = Math.min(255, c[0] + (hueIdx % 40));
        dst[p + 1] = c[1];
        dst[p + 2] = c[2];
        dst[p + 3] = Math.round(150 * alpha);
      }
    } else {
      const o = v * 3;
      dst[p] = DEPTH_LUT[o];
      dst[p + 1] = DEPTH_LUT[o + 1];
      dst[p + 2] = DEPTH_LUT[o + 2];
      dst[p + 3] = Math.round(255 * alpha);
    }
  }
  octx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = palette !== "edges" && palette !== "bodyparts";
  if (ctx.imageSmoothingEnabled) {
    ctx.imageSmoothingQuality = "high";
  }
  const dx = destRect ? destRect.x : 0;
  const dy = destRect ? destRect.y : 0;
  const dw = destRect ? destRect.width : w;
  const dh = destRect ? destRect.height : h;
  ctx.drawImage(offscreen, dx, dy, dw, dh);
  ctx.restore();
}

export function drawInstanceMaskSet(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement,
  maskSet: SpatialInstanceMaskSet,
  w: number,
  h: number,
  alpha: number,
  destRect?: OverlayCoverRect,
): void {
  const ids = decodeUint8Base64(maskSet.idMapBase64);
  const alphas = maskSet.alphaBase64 ? decodeUint8Base64(maskSet.alphaBase64) : null;
  const gw = maskSet.width;
  const gh = maskSet.height;
  if (ids.length < gw * gh) return;
  if (offscreen.width !== gw || offscreen.height !== gh) {
    offscreen.width = gw;
    offscreen.height = gh;
  }
  const octx = offscreen.getContext("2d");
  if (!octx) return;
  const img = octx.createImageData(gw, gh);
  const dst = img.data;
  for (let i = 0; i < gw * gh; i++) {
    const id = ids[i];
    const p = i * 4;
    if (id === 0) {
      dst[p + 3] = 0;
      continue;
    }
    const rgb = INSTANCE_PALETTE[(id - 1) % INSTANCE_PALETTE.length];
    const aScale = alphas && i < alphas.length ? alphas[i] / 255 : 1;
    dst[p] = rgb[0];
    dst[p + 1] = rgb[1];
    dst[p + 2] = rgb[2];
    dst[p + 3] = Math.round(145 * aScale * alpha);
  }
  octx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  const dx = destRect ? destRect.x : 0;
  const dy = destRect ? destRect.y : 0;
  const dw = destRect ? destRect.width : w;
  const dh = destRect ? destRect.height : h;
  ctx.drawImage(offscreen, dx, dy, dw, dh);
  ctx.restore();
}
