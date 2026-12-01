import {
  DEFAULT_CALIBRATION,
  createIdleControls,
  type NormBBox,
  type SpatialAudioState,
  type SpatialCalibrationConfig,
  type SpatialControlSignals,
  type SpatialFace,
  type SpatialHand,
  type SpatialInstanceMaskSet,
  type SpatialPose,
  type SpatialSubject,
  type Vec2,
} from "../protocol";
import { SpatialGestureEngine } from "./gesture-engine";
import { KinematicPoseSmoother } from "./kinematics";
import { getPoseRigSchema, isLandmarkVisible } from "./pose-rig-schema";

const SUBJECT_PALETTE = [
  "#34d399", // Emerald (Primary)
  "#38bdf8", // Sky
  "#c084fc", // Violet
  "#fbbf24", // Amber
  "#fb7185", // Rose
  "#2dd4bf", // Teal
] as const;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function bboxFromPoints(pts: Vec2[], pad = 0.04): NormBBox {
  if (pts.length === 0) return { x: 0.35, y: 0.2, w: 0.3, h: 0.6, score: 0.5 };
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const x = clamp01(minX - pad);
  const y = clamp01(minY - pad);
  const x2 = clamp01(maxX + pad);
  const y2 = clamp01(maxY + pad);
  return { x, y, w: Math.max(0.06, x2 - x), h: Math.max(0.08, y2 - y), score: 0.9 };
}

function bboxCenter(b: NormBBox): Vec2 {
  return { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 };
}

function bboxIou(a: NormBBox, b: NormBBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function poseWristPoints(pose: SpatialPose): Vec2[] {
  const schema = getPoseRigSchema(pose.rigFormat);
  const out: Vec2[] = [];
  for (const i of [schema.leftWrist, schema.rightWrist]) {
    if (i < pose.landmarks.length && isLandmarkVisible(pose.landmarks[i], 0.25)) {
      out.push({ x: pose.landmarks[i].x, y: pose.landmarks[i].y });
    }
  }
  return out;
}

interface InternalTrack {
  trackId: string;
  accentColor: string;
  bbox: NormBBox;
  lastSeenMs: number;
  identityId: string | null;
  displayName: string | null;
  gestureEngine: SpatialGestureEngine;
  poseSmoother: KinematicPoseSmoother;
  operatorHoldBoost: number;
}

interface DetectionCluster {
  bbox: NormBBox;
  pose: SpatialPose | null;
  face: SpatialFace | null;
  hands: SpatialHand[];
  instanceMaskId: number | null;
  identityId: string | null;
  displayName: string | null;
  backendTrackId: string | null;
}

export interface MultiSubjectUpdateResult {
  subjects: SpatialSubject[];
  primarySubjectId: string | null;
  /** Projected legacy v1 fields bound strictly to the Primary Operator (or merged in multi-user) */
  primaryControls: SpatialControlSignals;
  primaryPose: SpatialPose | null;
  primaryFace: SpatialFace | null;
  primaryHands: SpatialHand[];
  /** All hands annotated with owning subjectTrackId */
  annotatedHands: SpatialHand[];
}

/**
 * Pure-TS Multi-Subject Scene Graph, Persistent Track Association & Operator Arbitrator.
 *
 * Solves the multi-person room problem cleanly:
 * - Clusters poses, faces, hands, and person instance masks into canonical people.
 * - Maintains stable persistent Track IDs across motion & brief occlusion (IoU + centroid + identity match).
 * - Runs an isolated `SpatialGestureEngine` and `KinematicPoseSmoother` per person!
 * - Arbitrates Primary Operator Lock (auto-active / pinned / multi-user) so bystanders NEVER hijack controls.
 */
export class MultiSubjectTracker {
  private nextId = 1;
  private tracks = new Map<string, InternalTrack>();
  private currentPrimaryId: string | null = null;
  private pinnedIdentityId: string | null = null;

  reset(): void {
    this.tracks.clear();
    this.nextId = 1;
    this.currentPrimaryId = null;
    this.pinnedIdentityId = null;
  }

  update(params: {
    poses: SpatialPose[];
    faces: SpatialFace[];
    hands: SpatialHand[];
    instanceMasks?: SpatialInstanceMaskSet | null;
    backendSubjects?: SpatialSubject[];
    audio?: SpatialAudioState | null;
    timestampMs: number;
    calibration?: SpatialCalibrationConfig;
  }): MultiSubjectUpdateResult {
    const cal = params.calibration ?? DEFAULT_CALIBRATION;
    const now = params.timestampMs;

    // Evict stale tracks unseen for > 2.6s (keeps brief occlusions from flipping IDs)
    for (const [tid, tr] of this.tracks.entries()) {
      if (now - tr.lastSeenMs > 2600) {
        this.tracks.delete(tid);
      }
    }

    // 1. Build per-frame subject clusters from poses, person instance masks, faces, and orphan hands
    const clusters: DetectionCluster[] = [];

    if (params.backendSubjects && params.backendSubjects.length > 0) {
      for (const bs of params.backendSubjects.slice(0, cal.maxSubjects)) {
        clusters.push({
          bbox: bs.bbox,
          pose: bs.pose ?? null,
          face: bs.face ?? null,
          hands: [...(bs.hands ?? [])],
          instanceMaskId: bs.instanceMaskId ?? null,
          identityId: bs.identityId ?? null,
          displayName: bs.displayName ?? null,
          backendTrackId: bs.trackId,
        });
      }
    } else {
      // Seed clusters from poses first (strongest whole-body anchor)
      for (const pose of params.poses.slice(0, cal.maxSubjects)) {
        const bbox = pose.bbox ?? bboxFromPoints(pose.landmarks, 0.04);
        clusters.push({
          bbox,
          pose,
          face: null,
          hands: [],
          instanceMaskId: null,
          identityId: null,
          displayName: null,
          backendTrackId: pose.subjectTrackId ?? null,
        });
      }

      // Merge or seed from person instance masks (e.g., Apple Vision 4-person ANE!)
      if (params.instanceMasks) {
        for (const inst of params.instanceMasks.instances) {
          if (inst.kind !== "person") continue;
          let bestIdx = -1;
          let bestIou = 0.14;
          for (let i = 0; i < clusters.length; i++) {
            const iou = bboxIou(clusters[i].bbox, inst.bbox);
            if (iou > bestIou) {
              bestIou = iou;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0) {
            clusters[bestIdx].instanceMaskId = inst.instanceId;
          } else if (clusters.length < cal.maxSubjects) {
            clusters.push({
              bbox: inst.bbox,
              pose: null,
              face: null,
              hands: [],
              instanceMaskId: inst.instanceId,
              identityId: null,
              displayName: null,
              backendTrackId: inst.subjectTrackId ?? null,
            });
          }
        }
      }

      // Attach each face to its nearest overlapping cluster (or create a face-only subject)
      for (const face of params.faces.slice(0, cal.maxSubjects)) {
        const fBox: NormBBox = face.bbox ?? {
          x: clamp01(face.center.x - face.scaleNorm * 0.5),
          y: clamp01(face.center.y - face.scaleNorm * 0.6),
          w: Math.max(0.08, face.scaleNorm),
          h: Math.max(0.1, face.scaleNorm * 1.25),
        };
        let bestIdx = -1;
        let bestDist = 0.28;
        for (let i = 0; i < clusters.length; i++) {
          if (clusters[i].face) continue;
          const c = clusters[i];
          const insideX = face.center.x >= c.bbox.x - 0.06 && face.center.x <= c.bbox.x + c.bbox.w + 0.06;
          const insideY = face.center.y >= c.bbox.y - 0.08 && face.center.y <= c.bbox.y + c.bbox.h * 0.65;
          const headAnchor = c.pose?.landmarks[0] ?? bboxCenter(c.bbox);
          const d = Math.hypot(face.center.x - headAnchor.x, face.center.y - headAnchor.y);
          if ((insideX && insideY && d < bestDist + 0.14) || d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          clusters[bestIdx].face = face;
          clusters[bestIdx].identityId = face.identityId ?? clusters[bestIdx].identityId;
          clusters[bestIdx].displayName = face.displayName ?? clusters[bestIdx].displayName;
        } else if (clusters.length < cal.maxSubjects) {
          clusters.push({
            bbox: {
              x: clamp01(fBox.x - fBox.w * 0.45),
              y: fBox.y,
              w: Math.min(0.6, fBox.w * 1.9),
              h: Math.min(0.85, fBox.h * 3.2),
            },
            pose: null,
            face,
            hands: [],
            instanceMaskId: null,
            identityId: face.identityId ?? null,
            displayName: face.displayName ?? null,
            backendTrackId: face.subjectTrackId ?? null,
          });
        }
      }

      // Associate hands to their owning subject via pose wrists -> bbox proximity
      for (const hand of params.hands) {
        if (hand.subjectTrackId) {
          const explicit = clusters.find((c) => c.backendTrackId === hand.subjectTrackId);
          if (explicit && explicit.hands.length < 2) {
            explicit.hands.push(hand);
            continue;
          }
        }
        let bestIdx = -1;
        let bestDist = 0.36;
        for (let i = 0; i < clusters.length; i++) {
          const c = clusters[i];
          if (c.hands.length >= 2) continue;
          let d = Math.hypot(
            hand.palmCenter.x - bboxCenter(c.bbox).x,
            hand.palmCenter.y - bboxCenter(c.bbox).y,
          );
          if (c.pose) {
            const wrists = poseWristPoints(c.pose);
            for (const wr of wrists) {
              const dw = Math.hypot(hand.palmCenter.x - wr.x, hand.palmCenter.y - wr.y);
              if (dw < d) d = dw;
            }
          }
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          clusters[bestIdx].hands.push(hand);
        } else {
          // Group nearby orphan hands (2-hand spread gesture when pose/face are off!) into one subject
          let orphanIdx = -1;
          for (let i = 0; i < clusters.length; i++) {
            const c = clusters[i];
            if (!c.pose && !c.face && c.hands.length === 1) {
              const d = Math.hypot(
                hand.palmCenter.x - c.hands[0].palmCenter.x,
                hand.palmCenter.y - c.hands[0].palmCenter.y,
              );
              if (d < 0.65) {
                orphanIdx = i;
                break;
              }
            }
          }
          if (orphanIdx >= 0) {
            clusters[orphanIdx].hands.push(hand);
            clusters[orphanIdx].bbox = bboxFromPoints(
              clusters[orphanIdx].hands.map((h) => h.palmCenter),
              0.12,
            );
          } else if (clusters.length < cal.maxSubjects) {
            clusters.push({
              bbox: bboxFromPoints([hand.palmCenter, hand.indexTip], 0.12),
              pose: null,
              face: null,
              hands: [hand],
              instanceMaskId: null,
              identityId: null,
              displayName: null,
              backendTrackId: null,
            });
          }
        }
      }
    }

    // 2. Match clusters to persistent InternalTracks (Identity match -> Backend Track ID -> IoU/Centroid)
    const matchedTrackIds = new Set<string>();
    const assignedTracks: Array<{ cluster: DetectionCluster; track: InternalTrack }> = [];

    for (const cluster of clusters) {
      let matched: InternalTrack | undefined;

      if (cluster.backendTrackId && this.tracks.has(cluster.backendTrackId) && !matchedTrackIds.has(cluster.backendTrackId)) {
        matched = this.tracks.get(cluster.backendTrackId);
      }
      if (!matched && cluster.identityId) {
        for (const tr of this.tracks.values()) {
          if (!matchedTrackIds.has(tr.trackId) && tr.identityId === cluster.identityId) {
            matched = tr;
            break;
          }
        }
      }
      if (!matched) {
        let bestScore = 0.12;
        const cCenter = bboxCenter(cluster.bbox);
        for (const tr of this.tracks.values()) {
          if (matchedTrackIds.has(tr.trackId)) continue;
          const iou = bboxIou(cluster.bbox, tr.bbox);
          const dist = Math.hypot(cCenter.x - bboxCenter(tr.bbox).x, cCenter.y - bboxCenter(tr.bbox).y);
          const score = iou * 0.72 + Math.max(0, 1 - dist / 0.35) * 0.28;
          if (score > bestScore) {
            bestScore = score;
            matched = tr;
          }
        }
      }

      if (!matched) {
        const idNum = this.nextId++;
        const trackId = cluster.backendTrackId || `S${idNum}`;
        matched = {
          trackId,
          accentColor: SUBJECT_PALETTE[(idNum - 1) % SUBJECT_PALETTE.length],
          bbox: cluster.bbox,
          lastSeenMs: now,
          identityId: cluster.identityId,
          displayName: cluster.displayName,
          gestureEngine: new SpatialGestureEngine(),
          poseSmoother: new KinematicPoseSmoother(),
          operatorHoldBoost: 0,
        };
        this.tracks.set(trackId, matched);
      } else {
        matched.bbox = cluster.bbox;
        matched.lastSeenMs = now;
        if (cluster.identityId) matched.identityId = cluster.identityId;
        if (cluster.displayName) matched.displayName = cluster.displayName;
      }

      matchedTrackIds.add(matched.trackId);
      assignedTracks.push({ cluster, track: matched });
    }

    // 3. Per-subject kinematic smoothing, isolated gesture engine & operator arbitration scoring
    const annotatedHands: SpatialHand[] = [];
    const builtSubjects: SpatialSubject[] = [];

    for (const { cluster, track } of assignedTracks) {
      const smoothedPose = cluster.pose
        ? {
            ...track.poseSmoother.smoothPose(
              cluster.pose,
              now,
              cal.kinematicFilter,
              cal.minCutoffHz,
              cal.betaSpeed,
            ),
            subjectTrackId: track.trackId,
          }
        : null;

      const taggedHands = cluster.hands.map((h) => ({
        ...h,
        subjectTrackId: track.trackId,
      }));
      annotatedHands.push(...taggedHands);

      const taggedFace = cluster.face
        ? {
            ...cluster.face,
            subjectTrackId: track.trackId,
            identityId: cluster.face.identityId ?? track.identityId,
            displayName: cluster.face.displayName ?? track.displayName,
          }
        : null;

      const controls = track.gestureEngine.update({
        hands: taggedHands,
        face: taggedFace,
        pose: smoothedPose,
        timestampMs: now,
        calibration: cal,
      });

      const speakerProb = params.audio?.speakerScores?.[track.trackId] ?? 0;
      const isSpeaking =
        Boolean(params.audio?.vadActive && params.audio.activeSpeakerTrackId === track.trackId) ||
        speakerProb >= 0.55;

      // Compute Operator Priority Score:
      // Default `foreground-first` strongly favors the main foreground person closest to camera
      // + center framing + facing camera + sticky hysteresis so background bystanders never hijack lock.
      const priorityMode = String(
        cal.modelParams?.subjects?.operatorPriority ??
          cal.modelParams?.["browser:iou-tracker"]?.operatorPriority ??
          "foreground-first",
      );
      const areaScale = Math.min(1, Math.sqrt(Math.max(0.001, cluster.bbox.w * cluster.bbox.h)) * 1.45);
      const centerDist = Math.hypot(bboxCenter(cluster.bbox).x - 0.5, bboxCenter(cluster.bbox).y - 0.5);
      const centerScore = Math.max(0, 1 - centerDist * 1.4);
      const facingScore = taggedFace ? Math.max(0, 1 - Math.abs(taggedFace.yawDeg) / 50) : 0;

      let opScore = 0;
      if (priorityMode === "active-hands") {
        if (taggedHands.length > 0) opScore += 0.5 + (controls.gesture !== "idle" ? 0.16 : 0);
        opScore += areaScale * 0.28 + centerScore * 0.18 + facingScore * 0.22;
      } else if (priorityMode === "center-frame") {
        opScore += centerScore * 0.55 + areaScale * 0.3 + facingScore * 0.22;
        if (taggedHands.length > 0) opScore += 0.18;
      } else {
        // foreground-first (default Main-Person Isolation)
        opScore += areaScale * 0.55 + centerScore * 0.25 + facingScore * 0.22;
        if (taggedHands.length > 0) opScore += 0.22 + (controls.gesture !== "idle" ? 0.08 : 0);
      }
      if (isSpeaking) opScore += 0.25;
      // Stronger sticky hysteresis prevents flickering between primary operator & bystanders
      if (track.trackId === this.currentPrimaryId) {
        opScore += 0.28;
      }
      const isPinnedMatch =
        cal.operatorLockMode === "pinned-subject" &&
        (cal.pinnedSubjectId === track.trackId ||
          (this.pinnedIdentityId !== null && track.identityId === this.pinnedIdentityId));
      if (isPinnedMatch) {
        opScore += 2.5;
      }

      builtSubjects.push({
        trackId: track.trackId,
        identityId: track.identityId,
        displayName: track.displayName,
        accentColor: track.accentColor,
        isPrimaryOperator: false,
        operatorScore: Number(opScore.toFixed(3)),
        bbox: cluster.bbox,
        worldPositionM: smoothedPose?.rootMeters ?? null,
        pose: smoothedPose,
        face: taggedFace,
        hands: taggedHands,
        instanceMaskId: cluster.instanceMaskId,
        speaking: { active: isSpeaking, probability: Number(speakerProb.toFixed(2)) },
        action: null,
        controls,
      });
    }

    // 4. Select Primary Operator cleanly (preserving pinned identity across brief re-entries!)
    let primary: SpatialSubject | null = null;
    if (builtSubjects.length > 0) {
      if (cal.operatorLockMode === "pinned-subject" && cal.pinnedSubjectId) {
        primary =
          builtSubjects.find((s) => s.trackId === cal.pinnedSubjectId) ??
          (this.pinnedIdentityId
            ? builtSubjects.find((s) => s.identityId === this.pinnedIdentityId) ?? null
            : null);
        if (primary?.identityId) {
          this.pinnedIdentityId = primary.identityId;
        }
      } else {
        this.pinnedIdentityId = null;
      }
      if (!primary) {
        const sorted = [...builtSubjects].sort((a, b) => b.operatorScore - a.operatorScore);
        primary = sorted[0];
      }
      primary.isPrimaryOperator = true;
      this.currentPrimaryId = primary.trackId;
    } else {
      this.currentPrimaryId = null;
    }

    // In multi-user mode, if primary is idle, allow another active subject's controls to surface smoothly
    let activeControls = primary?.controls ?? createIdleControls();
    if (cal.operatorLockMode === "multi-user" && !activeControls.active) {
      const alt = builtSubjects.find((s) => s.controls.active);
      if (alt) activeControls = alt.controls;
    }

    return {
      subjects: builtSubjects,
      primarySubjectId: primary?.trackId ?? null,
      primaryControls: activeControls,
      primaryPose: primary?.pose ?? params.poses[0] ?? null,
      primaryFace: primary?.face ?? params.faces[0] ?? null,
      primaryHands:
        cal.operatorLockMode === "multi-user"
          ? annotatedHands
          : primary?.hands ?? [],
      annotatedHands,
    };
  }
}
