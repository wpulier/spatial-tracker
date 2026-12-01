import {
  encodeUint8Base64,
  type SpatialDepthField,
  type SpatialEdgeField,
  type SpatialFace,
  type SpatialHand,
  type SpatialLineSegment,
} from "../protocol";

export interface EdgesAndLinesResult {
  edges: SpatialEdgeField;
  lines: SpatialLineSegment[];
}

/**
 * Pure-TS <3ms Sobel edge field + gradient-aligned dominant line segment
 * extractor (`browser:sobel-hough`). Zero external model downloads; works
 * identically in browser or Node unit tests on any downsampled RGBA buffer.
 */
export function extractEdgesAndLinesFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  edgeThreshold = 44,
  mirrorX = false,
): EdgesAndLinesResult {
  const n = width * height;
  const gray = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = mirrorX ? width - 1 - x : x;
      const off = (y * width + sx) * 4;
      gray[y * width + x] = (rgba[off] * 77 + rgba[off + 1] * 150 + rgba[off + 2] * 29) >> 8;
    }
  }

  const mag = new Uint8Array(n);
  const gxArr = new Int16Array(n);
  const gyArr = new Int16Array(n);
  let strongCount = 0;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const tl = gray[idx - width - 1];
      const tc = gray[idx - width];
      const tr = gray[idx - width + 1];
      const ml = gray[idx - 1];
      const mr = gray[idx + 1];
      const bl = gray[idx + width - 1];
      const bc = gray[idx + width];
      const br = gray[idx + width + 1];

      const gx = -tl + tr - (ml << 1) + (mr << 1) - bl + br;
      const gy = -tl - (tc << 1) - tr + bl + (bc << 1) + br;
      gxArr[idx] = gx;
      gyArr[idx] = gy;
      const m = Math.min(255, (Math.abs(gx) + Math.abs(gy)) >> 2);
      if (m >= edgeThreshold) {
        mag[idx] = m;
        strongCount++;
      }
    }
  }

  // Fast coarse Hough accumulator across 36 orientation bins (5° resolution)
  const angleBins = 36;
  const diag = Math.ceil(Math.hypot(width, height));
  const rhoStep = 3;
  const rhoBins = Math.ceil((2 * diag) / rhoStep) + 1;
  const votes = new Uint16Array(angleBins * rhoBins);
  const minXArr = new Uint16Array(angleBins * rhoBins);
  const maxXArr = new Uint16Array(angleBins * rhoBins);
  const minYArr = new Uint16Array(angleBins * rhoBins);
  const maxYArr = new Uint16Array(angleBins * rhoBins);
  minXArr.fill(0xffff);
  minYArr.fill(0xffff);

  const cosTable = new Float32Array(angleBins);
  const sinTable = new Float32Array(angleBins);
  for (let a = 0; a < angleBins; a++) {
    const rad = (a * Math.PI) / angleBins;
    cosTable[a] = Math.cos(rad);
    sinTable[a] = Math.sin(rad);
  }

  for (let y = 2; y < height - 2; y += 1) {
    const row = y * width;
    for (let x = 2; x < width - 2; x += 1) {
      const idx = row + x;
      if (mag[idx] < edgeThreshold) continue;
      // Vote ONLY into the gradient's local normal orientation bin (±0) -> ~36x faster than blind Hough!
      let theta = Math.atan2(gyArr[idx], gxArr[idx]);
      if (theta < 0) theta += Math.PI;
      const a = Math.min(angleBins - 1, Math.floor((theta / Math.PI) * angleBins));
      const rho = x * cosTable[a] + y * sinTable[a];
      const rBin = Math.max(0, Math.min(rhoBins - 1, Math.round((rho + diag) / rhoStep)));
      const cell = a * rhoBins + rBin;
      votes[cell] += 1;
      if (x < minXArr[cell]) minXArr[cell] = x;
      if (x > maxXArr[cell]) maxXArr[cell] = x;
      if (y < minYArr[cell]) minYArr[cell] = y;
      if (y > maxYArr[cell]) maxYArr[cell] = y;
    }
  }

  const minVotes = Math.max(10, Math.round(Math.min(width, height) * 0.14));
  const candidates: Array<{ cell: number; count: number; a: number; rBin: number }> = [];
  for (let a = 0; a < angleBins; a++) {
    const base = a * rhoBins;
    for (let r = 0; r < rhoBins; r++) {
      const c = votes[base + r];
      if (c >= minVotes) {
        candidates.push({ cell: base + r, count: c, a, rBin: r });
      }
    }
  }
  candidates.sort((u, v) => v.count - u.count);

  const lines: SpatialLineSegment[] = [];
  const chosen: Array<{ a: number; rBin: number }> = [];
  for (const cand of candidates) {
    if (lines.length >= 16) break;
    // Non-maximum suppression in (theta, rho)
    const tooClose = chosen.some((prev) => {
      const da = Math.min(Math.abs(prev.a - cand.a), angleBins - Math.abs(prev.a - cand.a));
      return da <= 2 && Math.abs(prev.rBin - cand.rBin) <= 3;
    });
    if (tooClose) continue;

    const xMin = minXArr[cand.cell];
    const xMax = maxXArr[cand.cell];
    const yMin = minYArr[cand.cell];
    const yMax = maxYArr[cand.cell];
    const segLen = Math.hypot(xMax - xMin, yMax - yMin);
    if (segLen < Math.min(width, height) * 0.15) continue;

    // Line direction is perpendicular to gradient normal theta
    const lineAngleRad = (cand.a * Math.PI) / angleBins + Math.PI / 2;
    const dx = Math.cos(lineAngleRad);
    const dy = Math.sin(lineAngleRad);
    const cx = (xMin + xMax) * 0.5;
    const cy = (yMin + yMax) * 0.5;
    const half = segLen * 0.5;
    const x1 = Math.max(0, Math.min(1, (cx - dx * half) / width));
    const y1 = Math.max(0, Math.min(1, (cy - dy * half) / height));
    const x2 = Math.max(0, Math.min(1, (cx + dx * half) / width));
    const y2 = Math.max(0, Math.min(1, (cy + dy * half) / height));

    chosen.push({ a: cand.a, rBin: cand.rBin });
    lines.push({
      x1,
      y1,
      x2,
      y2,
      angleDeg: ((lineAngleRad * 180) / Math.PI + 180) % 180,
      strength: Math.min(1, cand.count / (minVotes * 3)),
    });
  }

  return {
    edges: {
      width,
      height,
      gridBase64: encodeUint8Base64(mag),
      density: Math.min(1, strongCount / Math.max(1, n)),
      engineId: "browser:sobel-hough",
    },
    lines,
  };
}

/**
 * Fast <1ms relative foreground depth proxy (`browser:depth-proxy`) combining
 * tracked head/torso mid-depth and hand palm/finger proximity with a calm room baseline.
 */
export function buildDepthProxyField(params: {
  hands: SpatialHand[];
  face?: SpatialFace | null;
  rgba?: Uint8ClampedArray | null;
  width?: number;
  height?: number;
  mirrorX?: boolean;
}): SpatialDepthField {
  const w = 64;
  const h = 36;
  const grid = new Uint8Array(w * h);

  // Calm perspective floor/wall baseline (deep background indigo -> subtle foreground floor)
  for (let y = 0; y < h; y++) {
    const base = Math.round(18 + (y / (h - 1)) * 28);
    grid.fill(base, y * w, (y + 1) * w);
  }

  // Subtle low-frequency room depth cue from downsampled RGBA (heavily damped to avoid luma flicker)
  if (params.rgba && params.width && params.height) {
    const sw = params.width;
    const sh = params.height;
    for (let y = 0; y < h; y++) {
      const sy = Math.min(sh - 1, Math.floor(((y + 0.5) / h) * sh));
      for (let x = 0; x < w; x++) {
        const sxRaw = Math.min(sw - 1, Math.floor(((x + 0.5) / w) * sw));
        const sx = params.mirrorX ? sw - 1 - sxRaw : sxRaw;
        const off = (sy * sw + sx) * 4;
        const luma = (params.rgba[off] * 77 + params.rgba[off + 1] * 150 + params.rgba[off + 2] * 29) >> 8;
        grid[y * w + x] = Math.min(110, Math.round(grid[y * w + x] * 0.88 + luma * 0.12));
      }
    }
  }

  const splatGaussian = (cx: number, cy: number, rx: number, ry: number, peak: number) => {
    const minY = Math.max(0, Math.floor(cy - ry));
    const maxY = Math.min(h - 1, Math.ceil(cy + ry));
    const minX = Math.max(0, Math.floor(cx - rx));
    const maxX = Math.min(w - 1, Math.ceil(cx + rx));
    const invRx = 1 / Math.max(1, rx);
    const invRy = 1 / Math.max(1, ry);
    for (let y = minY; y <= maxY; y++) {
      const dy = (y - cy) * invRy;
      const dy2 = dy * dy;
      for (let x = minX; x <= maxX; x++) {
        const dx = (x - cx) * invRx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const falloff = (1 - d2) * (1 - d2);
        const val = Math.round(peak * falloff);
        const idx = y * w + x;
        if (val > grid[idx]) grid[idx] = val;
      }
    }
  };

  let subjectDepthNorm = 0.25;

  // Soft body / head mid-depth silhouette when face is tracked (smooth magenta/rose zone!)
  const face = params.face;
  if (face?.center) {
    const faceScale = face.bbox ? Math.max(face.bbox.w, face.bbox.h) : 0.22;
    const bodyCloseness = Math.max(0.32, Math.min(0.66, 0.28 + faceScale * 1.15));
    subjectDepthNorm = Math.max(subjectDepthNorm, bodyCloseness);
    const fx = face.center.x * (w - 1);
    const fy = face.center.y * (h - 1);
    const headR = Math.max(6, faceScale * w * 0.72);
    // Head ellipse
    splatGaussian(fx, fy, headR * 0.85, headR * 1.05, Math.round(bodyCloseness * 255));
    // Shoulders & torso ellipse below head
    splatGaussian(
      fx,
      Math.min(h - 1, fy + headR * 1.65),
      headR * 1.85,
      headR * 1.6,
      Math.round(bodyCloseness * 0.9 * 255),
    );
  }

  // Bright closer hand + fingertip proximity field (vivid orange -> gold-yellow as hand approaches!)
  for (const hand of params.hands) {
    // Larger palm scaleNorm -> closer to camera (0.06 = far ~0.30, 0.24 = near ~0.98)
    const closeness = Math.max(0.28, Math.min(1, (hand.scaleNorm - 0.04) / 0.21));
    subjectDepthNorm = Math.max(subjectDepthNorm, closeness);
    const cx = hand.palmCenter.x * (w - 1);
    const cy = hand.palmCenter.y * (h - 1);
    const rad = Math.max(6.5, hand.scaleNorm * w * 1.12);
    const peak = Math.round(closeness * 255);
    splatGaussian(cx, cy, rad, rad * 1.05, peak);

    // Subtle extended finger lobes so open hands show finger silhouettes cleanly
    const lms = hand.landmarks;
    if (lms && lms.length >= 21) {
      const fingerR = Math.max(3.2, rad * 0.44);
      for (const tipIdx of [4, 8, 12, 16, 20]) {
        const tip = lms[tipIdx];
        if (!tip) continue;
        splatGaussian(tip.x * (w - 1), tip.y * (h - 1), fingerR, fingerR, Math.round(peak * 0.96));
      }
    }
  }

  return {
    width: w,
    height: h,
    gridBase64: encodeUint8Base64(grid),
    mode: "proxy",
    subjectDepthNorm,
    subjectDepthM: null,
    nearM: null,
    farM: null,
    engineId: "browser:depth-proxy",
  };
}
