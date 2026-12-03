/**
 * Pure TypeScript Temporal Edge Lock & Physics-Ready Surface Stabilizer.
 *
 * Converts noisy per-frame `frame.lines` (M-LSD / TEED / ELSED / Hough / Sobel)
 * and optional curved `frame.calibration3d.contours` into persistent, zero-jitter
 * collision surfaces (`SpatialSurface[]`) with:
 *   1. Collinear segment stitching (eliminates micro-cracks between shards)
 *   2. Foreground person & hand exclusion (`frame.segmentation` + `frame.hands`)
 *   3. Depth-discontinuity contrast scoring (`frame.depth`) to separate physical ledges from flat texture
 *   4. Multi-frame consensus hysteresis + EMA endpoint stabilization
 *   5. Gravity-aware classification (`ledge` / `ramp` / `wall`) with upward bounce normals
 *   6. Hard Snapshot Lock (`lock()`) + optional camera homography warp (`frame.motionFlow.homographyDelta`)
 *   7. Interactive surface toggling, removal, and manual user-drawn surfaces
 *
 * Zero React, MediaPipe, ONNX, or Three.js imports — safe for `@spatial-tracker/sdk/provider`
 * and 60 fps headless physics loops.
 */

import {
  decodeUint8Base64,
  type SpatialDepthField,
  type SpatialEdgeLockMode,
  type SpatialEdgeLockState,
  type SpatialFrame,
  type SpatialHand,
  type SpatialLineSegment,
  type SpatialMaskField,
  type SpatialNormalField,
  type SpatialSurface,
  type SpatialSurfaceKind,
  type Vec2,
} from "../protocol";

export interface EdgeLockOptions {
  /** Consecutive/accumulated frames required before promoting a candidate edge to a surface */
  minHits: number;
  /** Grace frames a scanning track survives brief occlusion before expiring */
  maxMissedFrames: number;
  /** Exponential moving average alpha for endpoint smoothing while scanning (0.05..0.8) */
  emaAlpha: number;
  /** Minimum normalized surface length (0.02..0.5) */
  minLengthNorm: number;
  /** Reject candidate edges overlapping `frame.segmentation` person mask or `frame.hands` halos */
  maskForeground: boolean;
  /** Reject flat low-contrast texture edges using `frame.depth` occlusion contrast & `frame.normals` crease folds */
  useDepthFilter: boolean;
  /** Minimum depth discontinuity contrast across edge normal when `useDepthFilter` is true */
  minDepthContrast: number;
  /** Minimum surface normal fold angle (degrees) across edge normal to qualify as a physical crease edge */
  minNormalFoldDeg: number;
  /** Also ingest Douglas-Peucker simplified curved `frame.calibration3d.contours` polylines (TEED / ANE contours) */
  includeContours: boolean;
  /** Douglas-Peucker simplification tolerance in normalized coordinates for curved contours */
  contourEpsilonNorm: number;
  /** Warp locked surfaces smoothly when `frame.motionFlow.homographyDelta` reports camera motion */
  trackHomography: boolean;
  /** Gently re-snap locked edges to fresh detections strictly outside the person mask (prevents drift) */
  slowRefreshOutsideMask: boolean;
  /** Blending factor (0.02..0.25) used when gently re-snapping locked surfaces outside the person mask */
  resnapAlpha: number;
  /** Default one-way platform behavior for horizontal ledges (objects toss upward through and land on top) */
  defaultLedgesOneWay: boolean;
  /** Minimum collider capsule thickness in normalized viewport units */
  defaultThicknessNorm: number;
  /** Maximum active surfaces emitted */
  maxSurfaces: number;
}

export const DEFAULT_EDGE_LOCK_OPTIONS: EdgeLockOptions = {
  minHits: 3,
  maxMissedFrames: 8,
  emaAlpha: 0.28,
  minLengthNorm: 0.06,
  maskForeground: true,
  useDepthFilter: false,
  minDepthContrast: 0.045,
  minNormalFoldDeg: 16,
  includeContours: false,
  contourEpsilonNorm: 0.012,
  trackHomography: false,
  slowRefreshOutsideMask: false,
  resnapAlpha: 0.08,
  defaultLedgesOneWay: false,
  defaultThicknessNorm: 0.009,
  maxSurfaces: 24,
};

export interface SurfaceColliderSegment {
  surfaceId: string;
  kind: SpatialSurfaceKind;
  a: Vec2;
  b: Vec2;
  normal: Vec2;
  lengthNorm: number;
  depthNorm: number | null;
  oneWay: boolean;
  thicknessNorm: number;
  locked: boolean;
}

interface CandidateSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  points?: Vec2[];
  angleDeg: number;
  strength: number;
  kindHint?: SpatialSurfaceKind;
}

interface InternalTrack {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  polyline?: Vec2[];
  angleDeg: number;
  strength: number;
  hits: number;
  missed: number;
  locked: boolean;
  enabled: boolean;
  oneWayOverride?: boolean;
  manual: boolean;
  kindHint?: SpatialSurfaceKind;
  depthNorm: number | null;
  depthContrast: number | null;
  normalFoldDeg: number | null;
  occludedByForeground: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function normalizeAngleDeg(rad: number): number {
  let deg = ((rad * 180) / Math.PI) % 180;
  if (deg < 0) deg += 180;
  return deg;
}

function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return d > 90 ? 180 - d : d;
}

function canonicalizeEndpoints(a: Vec2, b: Vec2): [Vec2, Vec2] {
  // Deterministic left-to-right (or top-to-bottom for verticals) ordering prevents EMA endpoint flipping
  if (Math.abs(a.x - b.x) > 0.015) {
    return a.x <= b.x ? [a, b] : [b, a];
  }
  return a.y <= b.y ? [a, b] : [b, a];
}

function pointToSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(p.x - px, p.y - py);
}

/**
 * Ramer-Douglas-Peucker polyline simplification: turns dense pixel contour chains
 * into clean, low-vertex physics polylines while preserving structural curvature.
 */
export function simplifyPolylineRDP(points: readonly Vec2[], epsilon = 0.012): Vec2[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToSegmentDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyPolylineRDP(points.slice(0, splitIdx + 1), epsilon);
    const right = simplifyPolylineRDP(points.slice(splitIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [
    { x: first.x, y: first.y },
    { x: last.x, y: last.y },
  ];
}

/**
 * Computes unit surface normal pointing toward the upward / bounce side in screen coords
 * (where +y points downward, so upward normal has ny <= 0).
 */
export function computeBounceNormal(a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { x: 0, y: -1 };
  let nx = -dy / len;
  let ny = dx / len;
  // Prefer upward-facing normal (ny < 0); for strictly vertical walls, prefer normal facing screen center
  if (Math.abs(ny) > 0.15) {
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
  } else {
    const mx = (a.x + b.x) * 0.5;
    const toCenter = 0.5 - mx;
    if (nx * toCenter < 0) {
      nx = -nx;
      ny = -ny;
    }
  }
  return { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) };
}

/**
 * Classifies a surface relative to camera gravity roll (`rollDeg`) into ledge / ramp / wall.
 */
export function classifySurfaceKind(
  angleDeg: number,
  rollDeg = 0,
  kindHint?: SpatialSurfaceKind,
): SpatialSurfaceKind {
  if (kindHint === "contour") return "contour";
  // Adjust segment angle into gravity-leveled frame
  let rel = (angleDeg - rollDeg) % 180;
  if (rel < 0) rel += 180;
  const horizErr = Math.min(rel, 180 - rel);
  if (horizErr <= 18) return "ledge";
  const vertErr = Math.abs(rel - 90);
  if (vertErr <= 18) return "wall";
  return "ramp";
}

/**
 * Pure-TS collinear segment stitching & deduplication:
 * Merges fragmented or overlapping line detections along the same shelf/table/wall
 * into continuous crack-free physics spans.
 */
export function mergeCollinearLines(
  lines: ReadonlyArray<Pick<SpatialLineSegment, "x1" | "y1" | "x2" | "y2" | "strength">>,
  opts?: {
    maxAngleDeg?: number;
    maxPerpDist?: number;
    maxGap?: number;
    minLengthNorm?: number;
    maxSegments?: number;
  },
): SpatialLineSegment[] {
  const maxAngleDeg = opts?.maxAngleDeg ?? 7.5;
  const maxPerpDist = opts?.maxPerpDist ?? 0.018;
  const maxGap = opts?.maxGap ?? 0.045;
  const minLengthNorm = opts?.minLengthNorm ?? 0.04;
  const maxSegments = opts?.maxSegments ?? 36;

  if (lines.length === 0) return [];

  const ordered = [...lines].sort((u, v) => {
    const lu = Math.hypot(u.x2 - u.x1, u.y2 - u.y1) * Math.max(0.1, u.strength);
    const lv = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) * Math.max(0.1, v.strength);
    return lv - lu;
  });

  interface Cluster {
    ux: number;
    uy: number;
    ox: number;
    oy: number;
    tMin: number;
    tMax: number;
    angleDeg: number;
    strength: number;
    weight: number;
  }

  const clusters: Cluster[] = [];
  for (const seg of ordered) {
    const len = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
    if (len < 1e-4) continue;
    const ang = normalizeAngleDeg(Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1));
    let merged = false;

    for (const cl of clusters) {
      if (angleDiffDeg(cl.angleDeg, ang) > maxAngleDeg) continue;
      const nx = -cl.uy;
      const ny = cl.ux;
      const d1 = Math.abs((seg.x1 - cl.ox) * nx + (seg.y1 - cl.oy) * ny);
      const d2 = Math.abs((seg.x2 - cl.ox) * nx + (seg.y2 - cl.oy) * ny);
      if (Math.max(d1, d2) > maxPerpDist) continue;

      const t1 = (seg.x1 - cl.ox) * cl.ux + (seg.y1 - cl.oy) * cl.uy;
      const t2 = (seg.x2 - cl.ox) * cl.ux + (seg.y2 - cl.oy) * cl.uy;
      const sMin = Math.min(t1, t2);
      const sMax = Math.max(t1, t2);
      if (sMax < cl.tMin - maxGap || sMin > cl.tMax + maxGap) continue;

      const wNew = Math.max(0.05, seg.strength * len);
      const wTot = cl.weight + wNew;
      const perpMid = ((seg.x1 + seg.x2) * 0.5 - cl.ox) * nx + ((seg.y1 + seg.y2) * 0.5 - cl.oy) * ny;
      const shift = perpMid * (wNew / wTot);
      cl.ox += nx * shift;
      cl.oy += ny * shift;
      cl.tMin = Math.min(cl.tMin, sMin);
      cl.tMax = Math.max(cl.tMax, sMax);
      cl.strength = Math.max(cl.strength, seg.strength);
      cl.weight = wTot;
      merged = true;
      break;
    }

    if (!merged) {
      const rad = (ang * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      const ox = (seg.x1 + seg.x2) * 0.5;
      const oy = (seg.y1 + seg.y2) * 0.5;
      const t1 = (seg.x1 - ox) * ux + (seg.y1 - oy) * uy;
      const t2 = (seg.x2 - ox) * ux + (seg.y2 - oy) * uy;
      clusters.push({
        ux,
        uy,
        ox,
        oy,
        tMin: Math.min(t1, t2),
        tMax: Math.max(t1, t2),
        angleDeg: ang,
        strength: seg.strength,
        weight: Math.max(0.05, seg.strength * len),
      });
    }
  }

  const out: SpatialLineSegment[] = [];
  for (const cl of clusters) {
    const rawA = {
      x: clamp(cl.ox + cl.ux * cl.tMin, 0, 1),
      y: clamp(cl.oy + cl.uy * cl.tMin, 0, 1),
    };
    const rawB = {
      x: clamp(cl.ox + cl.ux * cl.tMax, 0, 1),
      y: clamp(cl.oy + cl.uy * cl.tMax, 0, 1),
    };
    const [a, b] = canonicalizeEndpoints(rawA, rawB);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < minLengthNorm) continue;
    const ang = normalizeAngleDeg(Math.atan2(b.y - a.y, b.x - a.x));
    out.push({
      x1: Number(a.x.toFixed(4)),
      y1: Number(a.y.toFixed(4)),
      x2: Number(b.x.toFixed(4)),
      y2: Number(b.y.toFixed(4)),
      angleDeg: Number(ang.toFixed(1)),
      strength: Number(clamp(cl.strength, 0, 1).toFixed(3)),
    });
  }

  out.sort((u, v) => {
    const su = u.strength * Math.hypot(u.x2 - u.x1, u.y2 - u.y1);
    const sv = v.strength * Math.hypot(v.x2 - v.x1, v.y2 - v.y1);
    return sv - su;
  });
  return out.slice(0, maxSegments);
}

interface DecodedGrid {
  bytes: Uint8Array;
  width: number;
  height: number;
}

function decodeField(field: SpatialMaskField | SpatialDepthField | null | undefined): DecodedGrid | null {
  if (!field || !field.gridBase64 || field.width <= 0 || field.height <= 0) return null;
  try {
    const bytes = decodeUint8Base64(field.gridBase64);
    if (bytes.length < field.width * field.height) return null;
    return { bytes, width: field.width, height: field.height };
  } catch {
    return null;
  }
}

function sampleGridNorm(grid: DecodedGrid, nx: number, ny: number): number {
  const gx = clamp(Math.round(nx * (grid.width - 1)), 0, grid.width - 1);
  const gy = clamp(Math.round(ny * (grid.height - 1)), 0, grid.height - 1);
  return grid.bytes[gy * grid.width + gx] / 255;
}

function segmentOverlapsForeground(
  a: Vec2,
  b: Vec2,
  segMask: DecodedGrid | null,
  hands: readonly SpatialHand[],
): boolean {
  // Sample 5 points along segment against person segmentation mask
  if (segMask) {
    let fgHits = 0;
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const sx = a.x + (b.x - a.x) * t;
      const sy = a.y + (b.y - a.y) * t;
      if (sampleGridNorm(segMask, sx, sy) >= 0.45) fgHits++;
    }
    if (fgHits >= 3) return true;
  }

  // Also reject short/medium segments whose midpoint falls directly inside an active hand halo
  if (hands.length > 0) {
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    for (const h of hands) {
      const r = Math.max(0.06, (h.scaleNorm || 0.14) * 1.15);
      const dMid = Math.hypot(mx - h.palmCenter.x, my - h.palmCenter.y);
      if (dMid < r) {
        // Only reject if at least one endpoint is also near the hand (don't reject a long desk behind the hand!)
        const dA = Math.hypot(a.x - h.palmCenter.x, a.y - h.palmCenter.y);
        const dB = Math.hypot(b.x - h.palmCenter.x, b.y - h.palmCenter.y);
        if (Math.min(dA, dB) < r * 1.35) return true;
      }
    }
  }
  return false;
}

interface DecodedNormals {
  bytes: Uint8Array;
  width: number;
  height: number;
}

function decodeNormalsField(field: SpatialNormalField | null | undefined): DecodedNormals | null {
  if (!field || !field.rgbBase64 || field.width <= 0 || field.height <= 0) return null;
  try {
    const bytes = decodeUint8Base64(field.rgbBase64);
    if (bytes.length < field.width * field.height * 3) return null;
    return { bytes, width: field.width, height: field.height };
  } catch {
    return null;
  }
}

function sampleNormalVec(grid: DecodedNormals, nx: number, ny: number): [number, number, number] {
  const gx = clamp(Math.round(nx * (grid.width - 1)), 0, grid.width - 1);
  const gy = clamp(Math.round(ny * (grid.height - 1)), 0, grid.height - 1);
  const off = (gy * grid.width + gx) * 3;
  const vx = grid.bytes[off] / 127.5 - 1;
  const vy = grid.bytes[off + 1] / 127.5 - 1;
  const vz = grid.bytes[off + 2] / 127.5 - 1;
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

function sampleDepthMetrics(
  a: Vec2,
  b: Vec2,
  normal: Vec2,
  depthGrid: DecodedGrid | null,
  normalsGrid: DecodedNormals | null,
): { depthNorm: number | null; depthContrast: number | null; normalFoldDeg: number | null } {
  const offset = 0.025;
  const samples = 4;
  let depthNorm: number | null = null;
  let depthContrast: number | null = null;
  let normalFoldDeg: number | null = null;

  if (depthGrid) {
    let sumDepth = 0;
    let sumDiff = 0;
    for (let i = 1; i <= samples; i++) {
      const t = i / (samples + 1);
      const sx = a.x + (b.x - a.x) * t;
      const sy = a.y + (b.y - a.y) * t;
      const dCenter = sampleGridNorm(depthGrid, sx, sy);
      const dPos = sampleGridNorm(depthGrid, sx + normal.x * offset, sy + normal.y * offset);
      const dNeg = sampleGridNorm(depthGrid, sx - normal.x * offset, sy - normal.y * offset);
      sumDepth += dCenter;
      sumDiff += Math.abs(dPos - dNeg);
    }
    depthNorm = Number((sumDepth / samples).toFixed(3));
    depthContrast = Number((sumDiff / samples).toFixed(3));
  }

  if (normalsGrid) {
    let sumFold = 0;
    for (let i = 1; i <= samples; i++) {
      const t = i / (samples + 1);
      const sx = a.x + (b.x - a.x) * t;
      const sy = a.y + (b.y - a.y) * t;
      const nPos = sampleNormalVec(normalsGrid, sx + normal.x * offset, sy + normal.y * offset);
      const nNeg = sampleNormalVec(normalsGrid, sx - normal.x * offset, sy - normal.y * offset);
      const dot = clamp(nPos[0] * nNeg[0] + nPos[1] * nNeg[1] + nPos[2] * nNeg[2], -1, 1);
      sumFold += (Math.acos(dot) * 180) / Math.PI;
    }
    normalFoldDeg = Number((sumFold / samples).toFixed(1));
  }

  return { depthNorm, depthContrast, normalFoldDeg };
}

export class EdgeLockEngine {
  private opts: EdgeLockOptions;
  private mode: SpatialEdgeLockMode = "scanning";
  private tracks: InternalTrack[] = [];
  private nextId = 1;
  private scanFrames = 0;
  private lastRollDeg = 0;
  private homographyTracked = false;
  private lastHomographyRef: NonNullable<SpatialFrame["motionFlow"]>["homographyDelta"] | null = null;
  private foregroundMaskedCount = 0;

  constructor(options?: Partial<EdgeLockOptions>) {
    this.opts = { ...DEFAULT_EDGE_LOCK_OPTIONS, ...options };
  }

  public getOptions(): EdgeLockOptions {
    return { ...this.opts };
  }

  public setOptions(patch: Partial<EdgeLockOptions>): void {
    this.opts = { ...this.opts, ...patch };
  }

  public update(frame: SpatialFrame): SpatialEdgeLockState {
    if (typeof frame.calibration3d?.rollDeg === "number" && Number.isFinite(frame.calibration3d.rollDeg)) {
      this.lastRollDeg = frame.calibration3d.rollDeg;
    }
    const segMask = this.opts.maskForeground ? decodeField(frame.segmentation) : null;
    const depthGrid = decodeField(frame.depth);
    const normalsGrid = decodeNormalsField(frame.normals);
    const hands = this.opts.maskForeground ? frame.hands : [];

    if (this.mode === "locked") {
      // 1. Optional gentle camera homography drift compensation (handheld cameras only!).
      // Deduplicated by object identity so a single 15 Hz backend delta is NEVER re-applied at 60 fps!
      const hDelta = this.opts.trackHomography ? (frame.motionFlow?.homographyDelta ?? null) : null;
      this.homographyTracked = Boolean(hDelta);
      const isFreshDelta = Boolean(hDelta && hDelta !== this.lastHomographyRef);
      if (hDelta) this.lastHomographyRef = hDelta;
      const aboveDeadzone = Boolean(
        hDelta &&
          (Math.hypot(hDelta.dx, hDelta.dy) >= 0.0025 ||
            Math.abs(hDelta.rotDeg) >= 0.25 ||
            Math.abs(hDelta.scale - 1) >= 0.003),
      );
      if (
        isFreshDelta &&
        aboveDeadzone &&
        hDelta &&
        Math.abs(hDelta.dx) < 0.08 &&
        Math.abs(hDelta.dy) < 0.08 &&
        hDelta.scale >= 0.94 &&
        hDelta.scale <= 1.06 &&
        Math.abs(hDelta.rotDeg) < 5
      ) {
        const rad = (hDelta.rotDeg * Math.PI) / 180;
        const cos = Math.cos(rad) * hDelta.scale;
        const sin = Math.sin(rad) * hDelta.scale;
        const warp = (x: number, y: number): Vec2 => {
          const rx = x - 0.5;
          const ry = y - 0.5;
          return {
            x: clamp(0.5 + rx * cos - ry * sin + hDelta.dx, 0, 1),
            y: clamp(0.5 + rx * sin + ry * cos + hDelta.dy, 0, 1),
          };
        };
        for (const tr of this.tracks) {
          if (!tr.locked) continue;
          if (tr.polyline && tr.polyline.length >= 2) {
            tr.polyline = tr.polyline.map((p) => warp(p.x, p.y));
            const first = tr.polyline[0];
            const last = tr.polyline[tr.polyline.length - 1];
            tr.x1 = first.x;
            tr.y1 = first.y;
            tr.x2 = last.x;
            tr.y2 = last.y;
          } else {
            const [a, b] = canonicalizeEndpoints(warp(tr.x1, tr.y1), warp(tr.x2, tr.y2));
            tr.x1 = a.x;
            tr.y1 = a.y;
            tr.x2 = b.x;
            tr.y2 = b.y;
          }
          tr.angleDeg = normalizeAngleDeg(Math.atan2(tr.y2 - tr.y1, tr.x2 - tr.x1));
        }
      }

      // 2. Live foreground occlusion tag (informational — NEVER drops a locked collider!)
      for (const tr of this.tracks) {
        if (!tr.locked) continue;
        tr.occludedByForeground = segmentOverlapsForeground(
          { x: tr.x1, y: tr.y1 },
          { x: tr.x2, y: tr.y2 },
          segMask,
          hands,
        );
      }

      // 3. Optional gentle re-snap of unoccluded locked edges to fresh detections outside the person mask
      if (this.opts.slowRefreshOutsideMask && (frame.lines?.length ?? 0) > 0) {
        const fresh = mergeCollinearLines(frame.lines, {
          minLengthNorm: this.opts.minLengthNorm,
          maxSegments: Math.max(this.opts.maxSurfaces + 8, 28),
        });
        const snapAlpha = clamp(this.opts.resnapAlpha, 0.02, 0.25);
        for (const tr of this.tracks) {
          if (!tr.locked || tr.manual || tr.occludedByForeground || tr.polyline) continue;
          const trMid = { x: (tr.x1 + tr.x2) * 0.5, y: (tr.y1 + tr.y2) * 0.5 };
          let best: SpatialLineSegment | null = null;
          let bestDist = 0.022;
          for (const seg of fresh) {
            if (angleDiffDeg(tr.angleDeg, seg.angleDeg) > 6.5) continue;
            const a = { x: seg.x1, y: seg.y1 };
            const b = { x: seg.x2, y: seg.y2 };
            if (this.opts.maskForeground && segmentOverlapsForeground(a, b, segMask, hands)) continue;
            const d = pointToSegmentDistance(trMid, a, b);
            if (d < bestDist) {
              bestDist = d;
              best = seg;
            }
          }
          if (best) {
            const [ca, cb] = canonicalizeEndpoints({ x: best.x1, y: best.y1 }, { x: best.x2, y: best.y2 });
            tr.x1 += (ca.x - tr.x1) * snapAlpha;
            tr.y1 += (ca.y - tr.y1) * snapAlpha;
            tr.x2 += (cb.x - tr.x2) * snapAlpha;
            tr.y2 += (cb.y - tr.y2) * snapAlpha;
            tr.angleDeg = normalizeAngleDeg(Math.atan2(tr.y2 - tr.y1, tr.x2 - tr.x1));
          }
        }
      }

      this.foregroundMaskedCount = 0;
      return this.getState();
    }

    // --- SCANNING MODE ---
    this.homographyTracked = false;
    this.scanFrames += 1;

    // 1. Gather raw lines + optional simplified contour edges
    const mergedLines = mergeCollinearLines(frame.lines ?? [], {
      minLengthNorm: this.opts.minLengthNorm,
      maxSegments: Math.max(this.opts.maxSurfaces + 12, 32),
    });
    const candidates: CandidateSeg[] = mergedLines.map((l) => ({
      x1: l.x1,
      y1: l.y1,
      x2: l.x2,
      y2: l.y2,
      angleDeg: l.angleDeg,
      strength: l.strength,
    }));

    if (this.opts.includeContours && frame.calibration3d?.contours) {
      for (const c of frame.calibration3d.contours.slice(0, 10)) {
        if (!c.points || c.points.length < 2) continue;
        const simplified = simplifyPolylineRDP(c.points, this.opts.contourEpsilonNorm);
        if (simplified.length < 2) continue;
        let totalLen = 0;
        for (let i = 0; i < simplified.length - 1; i++) {
          totalLen += Math.hypot(
            simplified[i + 1].x - simplified[i].x,
            simplified[i + 1].y - simplified[i].y,
          );
        }
        if (totalLen < this.opts.minLengthNorm) continue;
        const first = simplified[0];
        const last = simplified[simplified.length - 1];
        candidates.push({
          x1: first.x,
          y1: first.y,
          x2: last.x,
          y2: last.y,
          points: simplified.length > 2 ? simplified : undefined,
          angleDeg: normalizeAngleDeg(Math.atan2(last.y - first.y, last.x - first.x)),
          strength: clamp(0.45 + totalLen * 0.65, 0.38, 0.92),
          kindHint: simplified.length > 2 ? "contour" : undefined,
        });
      }
    }

    // 2. Filter foreground person/hand clutter & score depth occlusion + surface-normal crease discontinuities
    let maskedCount = 0;
    const cleanCandidates: Array<
      CandidateSeg & { depthNorm: number | null; depthContrast: number | null; normalFoldDeg: number | null }
    > = [];
    for (const c of candidates) {
      const a = { x: c.x1, y: c.y1 };
      const b = { x: c.x2, y: c.y2 };
      if (this.opts.maskForeground && segmentOverlapsForeground(a, b, segMask, hands)) {
        maskedCount++;
        continue;
      }
      const normal = computeBounceNormal(a, b);
      const { depthNorm, depthContrast, normalFoldDeg } = sampleDepthMetrics(
        a,
        b,
        normal,
        depthGrid,
        normalsGrid,
      );
      if (this.opts.useDepthFilter && (depthContrast !== null || normalFoldDeg !== null)) {
        const passesDepthJump =
          depthContrast !== null && depthContrast >= this.opts.minDepthContrast;
        const passesNormalCrease =
          normalFoldDeg !== null && normalFoldDeg >= this.opts.minNormalFoldDeg;
        if (!passesDepthJump && !passesNormalCrease) {
          continue;
        }
      }
      cleanCandidates.push({ ...c, depthNorm, depthContrast, normalFoldDeg });
    }
    this.foregroundMaskedCount = maskedCount;

    // 3. Associate candidates to existing non-manual tracks
    const matchedTrackIndices = new Set<number>();
    const alpha = clamp(this.opts.emaAlpha, 0.05, 0.85);

    for (const cand of cleanCandidates) {
      const candMid = { x: (cand.x1 + cand.x2) * 0.5, y: (cand.y1 + cand.y2) * 0.5 };
      let bestIdx = -1;
      let bestScore = Infinity;

      for (let ti = 0; ti < this.tracks.length; ti++) {
        if (matchedTrackIndices.has(ti)) continue;
        const tr = this.tracks[ti];
        if (tr.manual) continue;
        const da = angleDiffDeg(tr.angleDeg, cand.angleDeg);
        if (da > 11) continue;
        const dist = pointToSegmentDistance(candMid, { x: tr.x1, y: tr.y1 }, { x: tr.x2, y: tr.y2 });
        if (dist > 0.036) continue;
        const trMid = { x: (tr.x1 + tr.x2) * 0.5, y: (tr.y1 + tr.y2) * 0.5 };
        const distRev = pointToSegmentDistance(trMid, { x: cand.x1, y: cand.y1 }, { x: cand.x2, y: cand.y2 });
        if (distRev > 0.045) continue;
        const score = dist + distRev + da * 0.002;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = ti;
        }
      }

      if (bestIdx >= 0) {
        matchedTrackIndices.add(bestIdx);
        const tr = this.tracks[bestIdx];
        const [ca, cb] = canonicalizeEndpoints({ x: cand.x1, y: cand.y1 }, { x: cand.x2, y: cand.y2 });
        tr.x1 = tr.x1 + (ca.x - tr.x1) * alpha;
        tr.y1 = tr.y1 + (ca.y - tr.y1) * alpha;
        tr.x2 = tr.x2 + (cb.x - tr.x2) * alpha;
        tr.y2 = tr.y2 + (cb.y - tr.y2) * alpha;
        tr.angleDeg = normalizeAngleDeg(Math.atan2(tr.y2 - tr.y1, tr.x2 - tr.x1));
        tr.strength = tr.strength + (cand.strength - tr.strength) * alpha;
        tr.hits = Math.min(120, tr.hits + 1);
        tr.missed = 0;
        if (cand.depthNorm !== null) {
          tr.depthNorm =
            tr.depthNorm === null ? cand.depthNorm : tr.depthNorm * (1 - alpha) + cand.depthNorm * alpha;
        }
        if (cand.depthContrast !== null) {
          tr.depthContrast =
            tr.depthContrast === null
              ? cand.depthContrast
              : tr.depthContrast * (1 - alpha) + cand.depthContrast * alpha;
        }
        if (cand.normalFoldDeg !== null) {
          tr.normalFoldDeg =
            tr.normalFoldDeg === null
              ? cand.normalFoldDeg
              : tr.normalFoldDeg * (1 - alpha) + cand.normalFoldDeg * alpha;
        }
        if (cand.points && cand.points.length > 2) {
          tr.polyline = cand.points;
        }
      } else if (this.tracks.length < this.opts.maxSurfaces * 3) {
        const [ca, cb] = cand.points
          ? [cand.points[0], cand.points[cand.points.length - 1]]
          : canonicalizeEndpoints({ x: cand.x1, y: cand.y1 }, { x: cand.x2, y: cand.y2 });
        this.tracks.push({
          id: `surf-${this.nextId++}`,
          x1: ca.x,
          y1: ca.y,
          x2: cb.x,
          y2: cb.y,
          polyline: cand.points,
          angleDeg: normalizeAngleDeg(Math.atan2(cb.y - ca.y, cb.x - ca.x)),
          strength: cand.strength,
          hits: 1,
          missed: 0,
          locked: false,
          enabled: true,
          manual: false,
          kindHint: cand.kindHint,
          depthNorm: cand.depthNorm,
          depthContrast: cand.depthContrast,
          normalFoldDeg: cand.normalFoldDeg,
          occludedByForeground: false,
        });
      }
    }

    // 4. Age unmatched non-manual tracks
    const survived: InternalTrack[] = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const tr = this.tracks[ti];
      if (tr.manual || matchedTrackIndices.has(ti)) {
        survived.push(tr);
      } else {
        tr.missed += 1;
        if (tr.missed <= this.opts.maxMissedFrames) {
          survived.push(tr);
        }
      }
    }
    this.tracks = survived;

    return this.getState();
  }

  /**
   * Freezes all currently promoted surfaces (or best live candidates if scanning just started)
   * into rock-solid, zero-jitter locked surfaces.
   */
  public lock(): SpatialEdgeLockState {
    const promoted = this.tracks.filter(
      (tr) => tr.manual || tr.hits >= this.opts.minHits,
    );
    const chosen =
      promoted.length > 0
        ? promoted
        : this.tracks
            .filter((tr) => Math.hypot(tr.x2 - tr.x1, tr.y2 - tr.y1) >= this.opts.minLengthNorm)
            .sort((a, b) => b.hits * b.strength - a.hits * a.strength)
            .slice(0, this.opts.maxSurfaces);

    this.tracks = chosen.slice(0, this.opts.maxSurfaces).map((tr) => ({
      ...tr,
      locked: true,
      missed: 0,
    }));
    this.mode = "locked";
    return this.getState();
  }

  /** Resumes live scanning without clearing existing surfaces. */
  public unlock(): SpatialEdgeLockState {
    this.mode = "scanning";
    this.homographyTracked = false;
    for (const tr of this.tracks) {
      tr.locked = false;
      tr.occludedByForeground = false;
    }
    return this.getState();
  }

  /** Clears auto-detected surfaces while preserving manual surfaces, and restarts scanning. */
  public rescan(): SpatialEdgeLockState {
    this.mode = "scanning";
    this.scanFrames = 0;
    this.homographyTracked = false;
    this.tracks = this.tracks.filter((tr) => tr.manual).map((tr) => ({ ...tr, locked: false }));
    return this.getState();
  }

  /** Clears every surface (auto-detected + manual) and returns to scanning. */
  public clear(): SpatialEdgeLockState {
    this.mode = "scanning";
    this.scanFrames = 0;
    this.homographyTracked = false;
    this.tracks = [];
    return this.getState();
  }

  /** Toggles a surface collider on/off (e.g. click to silence a false wall poster line). */
  public toggleSurface(id: string): SpatialEdgeLockState {
    const tr = this.tracks.find((t) => t.id === id);
    if (tr) tr.enabled = !tr.enabled;
    return this.getState();
  }

  /** Toggles one-way platform behavior on a specific surface (jump-through upward, solid on top). */
  public toggleOneWay(id: string): SpatialEdgeLockState {
    const tr = this.tracks.find((t) => t.id === id);
    if (tr) {
      const cur =
        tr.oneWayOverride !== undefined
          ? tr.oneWayOverride
          : classifySurfaceKind(tr.angleDeg, this.lastRollDeg, tr.kindHint) === "ledge" &&
            this.opts.defaultLedgesOneWay;
      tr.oneWayOverride = !cur;
    }
    return this.getState();
  }

  /** Permanently deletes a surface by ID. */
  public removeSurface(id: string): SpatialEdgeLockState {
    this.tracks = this.tracks.filter((t) => t.id !== id);
    return this.getState();
  }

  /** Adds a user-drawn custom bounce surface (always promoted immediately). */
  public addManualSurface(rawA: Vec2, rawB: Vec2): SpatialSurface {
    const [a, b] = canonicalizeEndpoints(
      { x: clamp(rawA.x, 0, 1), y: clamp(rawA.y, 0, 1) },
      { x: clamp(rawB.x, 0, 1), y: clamp(rawB.y, 0, 1) },
    );
    const tr: InternalTrack = {
      id: `surf-manual-${this.nextId++}`,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      angleDeg: normalizeAngleDeg(Math.atan2(b.y - a.y, b.x - a.x)),
      strength: 1,
      hits: Math.max(10, this.opts.minHits),
      missed: 0,
      locked: this.mode === "locked",
      enabled: true,
      manual: true,
      depthNorm: null,
      depthContrast: null,
      normalFoldDeg: null,
      occludedByForeground: false,
    };
    this.tracks.push(tr);
    return this.trackToSurface(tr);
  }

  /** Finds the closest visible surface to a normalized camera point (for click-to-toggle UI). */
  public findNearestSurface(pt: Vec2, maxDistNorm = 0.03): SpatialSurface | null {
    const visible = this.getState().surfaces;
    let best: SpatialSurface | null = null;
    let bestDist = maxDistNorm;
    for (const s of visible) {
      if (s.points.length < 2) continue;
      for (let i = 0; i < s.points.length - 1; i++) {
        const d = pointToSegmentDistance(pt, s.points[i], s.points[i + 1]);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
    }
    return best;
  }

  /** Returns clean physics-ready active collider segments (skips disabled surfaces). */
  public getActiveColliders(): SurfaceColliderSegment[] {
    const surfaces = this.getState().surfaces;
    const out: SurfaceColliderSegment[] = [];
    for (const s of surfaces) {
      if (s.enabled === false || s.points.length < 2) continue;
      for (let i = 0; i < s.points.length - 1; i++) {
        const a = s.points[i];
        const b = s.points[i + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 1e-3) continue;
        out.push({
          surfaceId: s.id,
          kind: s.kind,
          a,
          b,
          normal: computeBounceNormal(a, b),
          lengthNorm: len,
          depthNorm: s.depthNorm ?? null,
          oneWay: Boolean(s.oneWay),
          thicknessNorm: s.thicknessNorm ?? this.opts.defaultThicknessNorm,
          locked: s.locked,
        });
      }
    }
    return out;
  }

  private trackToSurface(tr: InternalTrack): SpatialSurface {
    const pts: Vec2[] =
      tr.polyline && tr.polyline.length >= 2
        ? tr.polyline.map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }))
        : [
            { x: Number(tr.x1.toFixed(4)), y: Number(tr.y1.toFixed(4)) },
            { x: Number(tr.x2.toFixed(4)), y: Number(tr.y2.toFixed(4)) },
          ];
    let lengthNorm = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      lengthNorm += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    }
    const a = pts[0];
    const b = pts[pts.length - 1];
    const normal = computeBounceNormal(a, b);
    const kind = classifySurfaceKind(tr.angleDeg, this.lastRollDeg, tr.kindHint);
    const hitScore = clamp(tr.hits / (this.opts.minHits + 4), 0, 1);
    const depthBonus = tr.depthContrast !== null ? clamp(tr.depthContrast * 1.5, 0, 0.2) : 0;
    const creaseBonus = tr.normalFoldDeg !== null ? clamp(tr.normalFoldDeg / 90, 0, 0.15) : 0;
    const confidence = tr.manual
      ? 1
      : Number(clamp(hitScore * 0.55 + tr.strength * 0.35 + depthBonus + creaseBonus, 0.1, 1).toFixed(3));
    const oneWay =
      tr.oneWayOverride !== undefined
        ? tr.oneWayOverride
        : kind === "ledge" && this.opts.defaultLedgesOneWay;
    return {
      id: tr.id,
      points: pts,
      normal,
      angleDeg: Number(tr.angleDeg.toFixed(1)),
      kind,
      lengthNorm: Number(lengthNorm.toFixed(4)),
      confidence,
      hits: tr.hits,
      locked: tr.locked,
      enabled: tr.enabled,
      manual: tr.manual || undefined,
      depthNorm: tr.depthNorm !== null ? Number(tr.depthNorm.toFixed(3)) : null,
      depthContrast: tr.depthContrast !== null ? Number(tr.depthContrast.toFixed(3)) : null,
      normalFoldDeg: tr.normalFoldDeg !== null ? Number(tr.normalFoldDeg.toFixed(1)) : null,
      oneWay,
      thicknessNorm: this.opts.defaultThicknessNorm,
      occludedByForeground: tr.occludedByForeground || undefined,
    };
  }

  public getState(): SpatialEdgeLockState {
    const promoted = this.tracks
      .filter((tr) => tr.manual || tr.locked || tr.hits >= this.opts.minHits)
      .map((tr) => this.trackToSurface(tr))
      .sort((a, b) => {
        if (Boolean(a.manual) !== Boolean(b.manual)) return a.manual ? -1 : 1;
        return b.confidence * b.lengthNorm - a.confidence * a.lengthNorm;
      })
      .slice(0, this.opts.maxSurfaces);

    const enabledList = promoted.filter((s) => s.enabled !== false);
    const stability =
      enabledList.length > 0
        ? Number(
            (enabledList.reduce((acc, s) => acc + s.confidence, 0) / enabledList.length).toFixed(3),
          )
        : 0;

    return {
      mode: this.mode,
      scanFrames: this.scanFrames,
      surfaces: promoted,
      homographyTracked: this.homographyTracked,
      stability,
      foregroundMaskedCount: this.foregroundMaskedCount,
    };
  }
}
