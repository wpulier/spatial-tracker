/**
 * Pure 2D & 3D Spatial Zones Evaluator (`src/core/spatial-zones.ts`).
 *
 * ZERO React, DOM, Three.js, GPU, or network imports — runs identically in Hub sessions,
 * standalone static web apps (`serviceUrl: null`), and headless unit tests.
 *
 * Supports:
 * - `polygon-2d`: normalized 2D ray-casting point-in-polygon hit-testing with dwell timers.
 * - `line-2d`: oriented tripwire segment-crossing detection with per-entity tracking and
 *   anti-double-count cooldowns.
 * - `surface-3d`: physical 3D calibrated-surface proximity slabs evaluated via
 *   `SpatialCoordinateGraph` (`projectWorldToSurfaceUv()`).
 */

import type { SpatialFrame, Vec2, Vec3 } from "../protocol";
import { getPoseRigSchema } from "../processors/pose-rig-schema";
import {
  projectWorldToSurfaceUv,
  type SpatialCoordinateGraph,
} from "./spatial-transforms";

export type SpatialZoneTarget =
  | "hand-index"
  | "hand-palm"
  | "pose-wrist"
  | "face"
  | "object";

export type SpatialZoneDefinition =
  | {
      id: string;
      label: string;
      kind: "polygon-2d";
      points: Vec2[];
      targets: SpatialZoneTarget[];
      objectLabels?: string[];
      color?: string;
    }
  | {
      id: string;
      label: string;
      kind: "line-2d";
      a: Vec2;
      b: Vec2;
      direction?: "positive" | "negative" | "both";
      targets: SpatialZoneTarget[];
      objectLabels?: string[];
      cooldownMs?: number;
      color?: string;
    }
  | {
      id: string;
      label: string;
      kind: "surface-3d";
      surfaceId: string;
      uvBounds?: { minU: number; maxU: number; minV: number; maxV: number };
      minDistM: number;
      maxDistM: number;
      targets: SpatialZoneTarget[];
      objectLabels?: string[];
      color?: string;
    };

export interface SpatialZoneState {
  id: string;
  label?: string;
  kind?: SpatialZoneDefinition["kind"];
  color?: string;
  /** Optional 2D geometry echoed for zero-boilerplate overlay rendering */
  points?: Vec2[];
  a?: Vec2;
  b?: Vec2;
  direction?: "positive" | "negative" | "both";
  inside: boolean;
  entered: boolean;
  exited: boolean;
  dwellMs: number;
  crossCount: number;
  crossedThisFrame: "positive" | "negative" | null;
  matchedCount: number;
}

interface ExtractedTargetPoint {
  entityKey: string;
  p2d: Vec2;
  worldM?: Vec3 | null;
}

/** Standard ray-casting point-in-polygon check in normalized [0..1] 2D image coordinates. */
export function pointInPolygon2D(pt: Vec2, polygon: readonly Vec2[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Checks whether moving from `prev` to `curr` properly intersects the finite segment `a -> b`.
 * Returns `"positive"` when crossing from negative to positive side of `(b - a)` (left-hand normal),
 * `"negative"` for the opposite direction, or `null` when no crossing occurred.
 */
export function detectSegmentCrossing2D(
  prev: Vec2,
  curr: Vec2,
  a: Vec2,
  b: Vec2,
): "positive" | "negative" | null {
  const dx = curr.x - prev.x;
  const dy = curr.y - prev.y;
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const denom = cross2D(dx, dy, sx, sy);
  if (Math.abs(denom) < 1e-9) return null;

  const qpx = a.x - prev.x;
  const qpy = a.y - prev.y;
  const t = cross2D(qpx, qpy, sx, sy) / denom;
  const u = cross2D(qpx, qpy, dx, dy) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;

  // Signed side of curr relative to segment a -> b
  const sidePrev = cross2D(sx, sy, prev.x - a.x, prev.y - a.y);
  const sideCurr = cross2D(sx, sy, curr.x - a.x, curr.y - a.y);
  if (sideCurr > sidePrev) return "positive";
  if (sideCurr < sidePrev) return "negative";
  return denom < 0 ? "positive" : "negative";
}

function approxWorldFromNorm2D(
  p2d: Vec2,
  zM: number,
  graph: SpatialCoordinateGraph,
): Vec3 {
  const cam = graph.cameraOriginM ?? { x: 0, y: 1.35, z: 2.2 };
  const fx = Math.max(0.2, graph.cameraIntrinsics.fxNorm || 1.05);
  const fy = Math.max(0.2, graph.cameraIntrinsics.fyNorm || 1.86);
  const cx = graph.cameraIntrinsics.cxNorm ?? 0.5;
  const cy = graph.cameraIntrinsics.cyNorm ?? 0.5;
  const depth = Math.max(0.15, zM);
  const xLocal = ((p2d.x - cx) / fx) * depth;
  const yLocal = ((cy - p2d.y) / fy) * depth;
  return {
    x: cam.x + xLocal,
    y: cam.y + yLocal,
    z: cam.z - depth,
  };
}

/**
 * Distinguishes MediaPipe's hand/hip-local `worldLandmarks` (centroid near `(0,0,0)` with small
 * radius) from room-world 3D coordinates (calibrated rig space where `y` is height above floor
 * and `z` is room depth). Prevents feeding hand-local `(0,0,0)` directly into room surfaces.
 */
function isLocalCenteredLandmarks(
  worldLandmarks: readonly Vec3[] | undefined,
  maxRadiusM: number,
): boolean {
  if (!worldLandmarks || worldLandmarks.length === 0) return false;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let maxAbs = 0;
  let count = 0;
  for (const lm of worldLandmarks) {
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y) || !Number.isFinite(lm.z)) continue;
    sx += lm.x;
    sy += lm.y;
    sz += lm.z;
    const m = Math.max(Math.abs(lm.x), Math.abs(lm.y), Math.abs(lm.z));
    if (m > maxAbs) maxAbs = m;
    count += 1;
  }
  if (count === 0) return false;
  const centroidDist = Math.hypot(sx / count, sy / count, sz / count);
  return centroidDist < 0.08 && maxAbs < maxRadiusM;
}

function extractTargetPoints(
  frame: SpatialFrame,
  targets: readonly SpatialZoneTarget[],
  objectLabels?: readonly string[],
  coordGraph?: SpatialCoordinateGraph | null,
): ExtractedTargetPoint[] {
  const out: ExtractedTargetPoint[] = [];
  const want = new Set(targets);
  const labelFilter =
    objectLabels && objectLabels.length > 0
      ? new Set(objectLabels.map((l) => l.trim().toLowerCase()).filter(Boolean))
      : null;

  const fallbackDepthM =
    typeof frame.depth?.subjectDepthM === "number" && Number.isFinite(frame.depth.subjectDepthM)
      ? frame.depth.subjectDepthM
      : 1.2;

  if (want.has("hand-index") || want.has("hand-palm")) {
    for (let i = 0; i < (frame.hands?.length ?? 0); i++) {
      const hand = frame.hands[i];
      const baseKey = `hand:${hand.handedness || i}:${hand.id || i}`;
      const handWorldIsLocal = isLocalCenteredLandmarks(hand.worldLandmarks, 0.28);
      if (want.has("hand-index")) {
        const lm8 = hand.landmarks?.[8];
        const pt = hand.indexTip ?? lm8;
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          const rawW3 = !handWorldIsLocal ? hand.worldLandmarks?.[8] : undefined;
          const w3 =
            rawW3 ??
            (coordGraph ? approxWorldFromNorm2D(pt, fallbackDepthM, coordGraph) : null);
          out.push({ entityKey: `${baseKey}:idx`, p2d: { x: pt.x, y: pt.y }, worldM: w3 });
        }
      }
      if (want.has("hand-palm")) {
        const pt = hand.palmCenter ?? hand.landmarks?.[9] ?? hand.landmarks?.[0];
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          const rawW3 = !handWorldIsLocal ? hand.worldLandmarks?.[9] : undefined;
          const w3 =
            rawW3 ??
            (coordGraph ? approxWorldFromNorm2D(pt, fallbackDepthM, coordGraph) : null);
          out.push({ entityKey: `${baseKey}:palm`, p2d: { x: pt.x, y: pt.y }, worldM: w3 });
        }
      }
    }
  }

  if (want.has("pose-wrist")) {
    const poses = frame.poses && frame.poses.length > 0 ? frame.poses : frame.pose ? [frame.pose] : [];
    for (let pIdx = 0; pIdx < poses.length; pIdx++) {
      const pose = poses[pIdx];
      const lms = pose?.landmarks;
      if (!lms || lms.length === 0) continue;
      const rig = getPoseRigSchema(pose.rigFormat);
      const wristIndices = [rig.leftWrist, rig.rightWrist];
      const poseWorldIsLocal = isLocalCenteredLandmarks(pose.worldLandmarks, 1.1);
      const rootM = pose.rootMeters;
      for (const wi of wristIndices) {
        const w = lms[wi];
        if (w && Number.isFinite(w.x) && Number.isFinite(w.y)) {
          const rawW3 = pose.worldLandmarks?.[wi];
          let w3: Vec3 | null = null;
          if (rawW3 && Number.isFinite(rawW3.x) && Number.isFinite(rawW3.y) && Number.isFinite(rawW3.z)) {
            if (!poseWorldIsLocal) {
              w3 = rawW3;
            } else if (rootM && Number.isFinite(rootM.x) && Number.isFinite(rootM.y) && Number.isFinite(rootM.z)) {
              w3 = { x: rootM.x + rawW3.x, y: rootM.y + rawW3.y, z: rootM.z + rawW3.z };
            }
          }
          if (!w3 && coordGraph) {
            w3 = approxWorldFromNorm2D(w, fallbackDepthM, coordGraph);
          }
          out.push({ entityKey: `pose:${pIdx}:wrist:${wi}`, p2d: { x: w.x, y: w.y }, worldM: w3 });
        }
      }
    }
  }

  if (want.has("face")) {
    const faces = frame.faces && frame.faces.length > 0 ? frame.faces : frame.face ? [frame.face] : [];
    for (let fIdx = 0; fIdx < faces.length; fIdx++) {
      const f = faces[fIdx];
      const box = f?.bbox;
      const pt =
        box && Number.isFinite(box.x) && Number.isFinite(box.y)
          ? { x: box.x + box.w * 0.5, y: box.y + box.h * 0.5 }
          : f?.center && Number.isFinite(f.center.x) && Number.isFinite(f.center.y)
            ? { x: f.center.x, y: f.center.y }
            : null;
      if (pt) {
        out.push({
          entityKey: `face:${f.subjectTrackId ?? fIdx}`,
          p2d: pt,
          worldM: coordGraph ? approxWorldFromNorm2D(pt, fallbackDepthM, coordGraph) : null,
        });
      }
    }
  }

  if (want.has("object") && Array.isArray(frame.objects)) {
    for (let oIdx = 0; oIdx < frame.objects.length; oIdx++) {
      const obj = frame.objects[oIdx];
      if (!obj?.bbox) continue;
      if (labelFilter && !labelFilter.has(String(obj.label || "").trim().toLowerCase())) {
        continue;
      }
      const pt = { x: obj.bbox.x + obj.bbox.w * 0.5, y: obj.bbox.y + obj.bbox.h * 0.5 };
      const entityKey = obj.trackId
        ? `obj:${obj.trackId}`
        : `obj:${String(obj.label || "anon").trim().toLowerCase()}#${oIdx}`;
      out.push({
        entityKey,
        p2d: pt,
        worldM: coordGraph ? approxWorldFromNorm2D(pt, fallbackDepthM, coordGraph) : null,
      });
    }
  }

  return out;
}

interface InternalZoneMemory {
  wasInside: boolean;
  dwellMs: number;
  crossCount: number;
  prevPositions: Map<string, Vec2>;
  lastCrossAtMsByEntity: Map<string, number>;
}

/**
 * Pure stateful evaluator for 2D polygons, oriented tripwires, and 3D calibrated surface slabs.
 */
export class SpatialZoneEvaluator {
  private readonly memory = new Map<string, InternalZoneMemory>();
  private elapsedMs = 0;

  reset(): void {
    this.memory.clear();
    this.elapsedMs = 0;
  }

  evaluate(
    zones: readonly SpatialZoneDefinition[],
    frame: SpatialFrame,
    dtSec: number,
    coordGraph?: SpatialCoordinateGraph | null,
  ): Record<string, SpatialZoneState> {
    const dtMs = Math.max(0, Math.min(500, (Number.isFinite(dtSec) ? dtSec : 1 / 60) * 1000));
    this.elapsedMs += dtMs;
    const nowMs = frame.timestampMs > 0 ? frame.timestampMs : this.elapsedMs;
    const out: Record<string, SpatialZoneState> = {};

    const activeIds = new Set<string>();
    for (const z of zones) {
      activeIds.add(z.id);
      let mem = this.memory.get(z.id);
      if (!mem) {
        mem = {
          wasInside: false,
          dwellMs: 0,
          crossCount: 0,
          prevPositions: new Map(),
          lastCrossAtMsByEntity: new Map(),
        };
        this.memory.set(z.id, mem);
      }

      const pts = extractTargetPoints(frame, z.targets, z.objectLabels, coordGraph);
      let matchedCount = 0;
      let crossedThisFrame: "positive" | "negative" | null = null;

      if (z.kind === "polygon-2d") {
        for (const pt of pts) {
          if (pointInPolygon2D(pt.p2d, z.points)) {
            matchedCount += 1;
          }
        }
      } else if (z.kind === "line-2d") {
        const cooldownMs = Math.max(0, z.cooldownMs ?? 350);
        const dirFilter = z.direction ?? "both";
        const seenKeys = new Set<string>();
        for (const pt of pts) {
          seenKeys.add(pt.entityKey);
          const prev = mem.prevPositions.get(pt.entityKey);
          if (prev) {
            const crossDir = detectSegmentCrossing2D(prev, pt.p2d, z.a, z.b);
            if (crossDir && (dirFilter === "both" || dirFilter === crossDir)) {
              const lastCross = mem.lastCrossAtMsByEntity.get(pt.entityKey) ?? -Infinity;
              if (nowMs - lastCross >= cooldownMs) {
                mem.crossCount += 1;
                mem.lastCrossAtMsByEntity.set(pt.entityKey, nowMs);
                crossedThisFrame = crossDir;
                matchedCount += 1;
              }
            }
          }
          mem.prevPositions.set(pt.entityKey, pt.p2d);
        }
        // Drop disappeared entities so re-entry from afar never creates phantom teleport crossings,
        // and prune expired cooldown entries so `lastCrossAtMsByEntity` cannot grow unboundedly.
        for (const k of Array.from(mem.prevPositions.keys())) {
          if (!seenKeys.has(k)) {
            mem.prevPositions.delete(k);
          }
        }
        const staleCooldownMs = Math.max(cooldownMs * 2, 10_000);
        for (const [k, lastAt] of Array.from(mem.lastCrossAtMsByEntity.entries())) {
          if (!seenKeys.has(k) && nowMs - lastAt > staleCooldownMs) {
            mem.lastCrossAtMsByEntity.delete(k);
          }
        }
      } else if (z.kind === "surface-3d") {
        const surface = coordGraph?.surfaces?.[z.surfaceId];
        if (surface) {
          const minU = z.uvBounds?.minU ?? 0;
          const maxU = z.uvBounds?.maxU ?? 1;
          const minV = z.uvBounds?.minV ?? 0;
          const maxV = z.uvBounds?.maxV ?? 1;
          const loD = Math.min(z.minDistM, z.maxDistM);
          const hiD = Math.max(z.minDistM, z.maxDistM);
          for (const pt of pts) {
            if (!pt.worldM) continue;
            const proj = projectWorldToSurfaceUv(pt.worldM, surface);
            if (
              proj.u >= minU &&
              proj.u <= maxU &&
              proj.v >= minV &&
              proj.v <= maxV &&
              proj.signedDistanceM >= loD &&
              proj.signedDistanceM <= hiD
            ) {
              matchedCount += 1;
            }
          }
        }
      }

      const inside = z.kind === "line-2d" ? crossedThisFrame !== null : matchedCount > 0;
      const entered = inside && !mem.wasInside;
      const exited = !inside && mem.wasInside;
      if (inside && z.kind !== "line-2d") {
        mem.dwellMs = mem.wasInside ? mem.dwellMs + dtMs : dtMs;
      } else {
        mem.dwellMs = 0;
      }
      mem.wasInside = inside;

      out[z.id] = {
        id: z.id,
        label: z.label,
        kind: z.kind,
        color: z.color,
        ...(z.kind === "polygon-2d" ? { points: z.points } : {}),
        ...(z.kind === "line-2d" ? { a: z.a, b: z.b, direction: z.direction ?? "both" } : {}),
        inside,
        entered,
        exited,
        dwellMs: Math.round(mem.dwellMs),
        crossCount: mem.crossCount,
        crossedThisFrame,
        matchedCount,
      };
    }

    // Prune stale zone memories if recipe changed
    for (const oldId of Array.from(this.memory.keys())) {
      if (!activeIds.has(oldId)) {
        this.memory.delete(oldId);
      }
    }

    return out;
  }
}
