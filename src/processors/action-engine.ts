import type {
  BodyActionKind,
  BodyLocomotionState,
  ProjectorStageCalibration,
  SpatialAvatarPose,
  SpatialBodyActionEvent,
  SpatialBodyActionState,
  SpatialObject,
  Vec3,
} from "../protocol";
import { vec3Dist, vec3Len, vec3Normalize, vec3Sub } from "./kinematics-3d";
import { createDefaultProjectorCalibration, pointRayToWallUv } from "./projector-calibration";

interface HistorySample {
  tMs: number;
  hips: Vec3;
  chest: Vec3;
  head: Vec3;
  leftShoulder: Vec3;
  rightShoulder: Vec3;
  leftElbow: Vec3;
  rightElbow: Vec3;
  leftHand: Vec3;
  rightHand: Vec3;
  leftFoot: Vec3;
  rightFoot: Vec3;
  turnYawDeg: number;
  stageZone: "inside" | "entering" | "outside";
}

export interface ActionEngineInput {
  avatar: SpatialAvatarPose | null;
  objects?: readonly SpatialObject[];
  stageCalibration?: ProjectorStageCalibration | null;
  neuralAction?: SpatialBodyActionState["neuralAction"];
  timestampMs: number;
}

const MAX_HISTORY = 48;
const MAX_EVENTS = 12;

export class SpatialBodyActionEngine {
  private history: HistorySample[] = [];
  private events: SpatialBodyActionEvent[] = [];
  private eventSeq = 0;
  private cooldownUntil = new Map<BodyActionKind, number>();
  private standingHipY = 0.94;
  private standingHeadY = 1.62;
  private prevWasPresent = false;
  private prevStageZone: "inside" | "entering" | "outside" = "outside";
  private wasAirborne = false;
  private landedAtMs = -10_000;
  private squatStartedMs: number | null = null;
  private raiseBothStartedMs: number | null = null;
  private lastPropLabel: string | null = null;

  reset(): void {
    this.history = [];
    this.events = [];
    this.eventSeq = 0;
    this.cooldownUntil.clear();
    this.standingHipY = 0.94;
    this.standingHeadY = 1.62;
    this.prevWasPresent = false;
    this.prevStageZone = "outside";
    this.wasAirborne = false;
    this.landedAtMs = -10_000;
    this.squatStartedMs = null;
    this.raiseBothStartedMs = null;
    this.lastPropLabel = null;
  }

  private emitEvent(
    kind: BodyActionKind,
    confidence: number,
    nowMs: number,
    cooldownMs: number,
    extra?: { wallUv?: { x: number; y: number } | null; objectLabel?: string | null },
  ): boolean {
    const until = this.cooldownUntil.get(kind) ?? 0;
    if (nowMs < until) return false;
    this.cooldownUntil.set(kind, nowMs + cooldownMs);
    this.events.push({
      seq: ++this.eventSeq,
      kind,
      confidence: Number(Math.max(0, Math.min(1, confidence)).toFixed(2)),
      startedAtMs: Math.round(nowMs),
      wallUv: extra?.wallUv ?? null,
      objectLabel: extra?.objectLabel ?? null,
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.shift();
    }
    return true;
  }

  update(input: ActionEngineInput): SpatialBodyActionState {
    const { avatar, objects, neuralAction, timestampMs } = input;
    const cal = input.stageCalibration ?? createDefaultProjectorCalibration(true);
    const activeActions: BodyActionKind[] = [];

    if (!avatar || avatar.presenceAlpha < 0.15) {
      if (this.prevWasPresent) {
        this.emitEvent("walk-out", 0.92, timestampMs, 700);
        this.prevWasPresent = false;
        this.prevStageZone = "outside";
      }
      return {
        locomotion: "idle",
        stance: "standing",
        activeActions: [],
        events: [...this.events],
        wallCursor: null,
        neuralAction: neuralAction ?? null,
        engineId: "sdk:body-action-engine",
      };
    }

    const j = avatar.worldJointsM;
    const hips = j.hips ?? avatar.rootPositionM;
    const chest = j.chest ?? { x: hips.x, y: hips.y + 0.42, z: hips.z };
    const head = j.head ?? { x: chest.x, y: chest.y + 0.28, z: chest.z };
    const leftShoulder = j.leftUpperArm ?? { x: chest.x + 0.18, y: chest.y, z: chest.z };
    const rightShoulder = j.rightUpperArm ?? { x: chest.x - 0.18, y: chest.y, z: chest.z };
    const leftElbow = j.leftLowerArm ?? { x: leftShoulder.x + 0.25, y: leftShoulder.y - 0.1, z: leftShoulder.z };
    const rightElbow = j.rightLowerArm ?? { x: rightShoulder.x - 0.25, y: rightShoulder.y - 0.1, z: rightShoulder.z };
    const leftHand = j.leftHand ?? { x: leftElbow.x + 0.24, y: leftElbow.y - 0.1, z: leftElbow.z };
    const rightHand = j.rightHand ?? { x: rightElbow.x - 0.24, y: rightElbow.y - 0.1, z: rightElbow.z };
    const leftFoot = j.leftFoot ?? { x: hips.x + 0.1, y: 0, z: hips.z };
    const rightFoot = j.rightFoot ?? { x: hips.x - 0.1, y: 0, z: hips.z };

    // Walk-in / Walk-out stage-box transitions
    if (!this.prevWasPresent || (this.prevStageZone === "outside" && avatar.stageZone === "inside")) {
      this.emitEvent("walk-in", 0.95, timestampMs, 900);
      activeActions.push("walk-in");
    } else if (this.prevStageZone === "inside" && avatar.stageZone === "outside") {
      this.emitEvent("walk-out", 0.9, timestampMs, 900);
      activeActions.push("walk-out");
    }
    this.prevWasPresent = true;
    this.prevStageZone = avatar.stageZone;

    const sample: HistorySample = {
      tMs: timestampMs,
      hips,
      chest,
      head,
      leftShoulder,
      rightShoulder,
      leftElbow,
      rightElbow,
      leftHand,
      rightHand,
      leftFoot,
      rightFoot,
      turnYawDeg: avatar.turnYawDeg,
      stageZone: avatar.stageZone,
    };
    this.history.push(sample);
    if (this.history.length > MAX_HISTORY) this.history.shift();

    const minFootY = Math.min(leftFoot.y, rightFoot.y);
    const maxFootY = Math.max(leftFoot.y, rightFoot.y);

    // Update standing baseline height when both feet are near floor and torso is upright
    if (minFootY < 0.08 && maxFootY < 0.12 && hips.y > 0.65 && head.y - hips.y > 0.45) {
      if (this.history.length < 15) {
        this.standingHipY = Math.max(this.standingHipY * 0.85 + hips.y * 0.15, hips.y * 0.95);
        this.standingHeadY = Math.max(this.standingHeadY * 0.85 + head.y * 0.15, head.y * 0.95);
      } else if (hips.y > this.standingHipY * 0.9) {
        this.standingHipY = this.standingHipY * 0.98 + hips.y * 0.02;
        this.standingHeadY = this.standingHeadY * 0.98 + head.y * 0.02;
      }
    }

    // Kinematics over short window (~100ms) for smooth velocity
    const refIdx = Math.max(0, this.history.length - 4);
    const ref = this.history[refIdx];
    const winDt = Math.max(0.016, (timestampMs - ref.tMs) / 1000);

    const pelvisVx = (hips.x - ref.hips.x) / winDt;
    const pelvisVy = (hips.y - ref.hips.y) / winDt;
    const pelvisVz = (hips.z - ref.hips.z) / winDt;
    const horizSpeed = Math.hypot(pelvisVx, pelvisVz);

    const lHandVel = vec3Sub(leftHand, ref.leftHand);
    const rHandVel = vec3Sub(rightHand, ref.rightHand);
    const lHandSpeed = vec3Len(lHandVel) / winDt;
    const rHandSpeed = vec3Len(rHandVel) / winDt;

    const lFootSpeed = vec3Dist(leftFoot, ref.leftFoot) / winDt;
    const rFootSpeed = vec3Dist(rightFoot, ref.rightFoot) / winDt;

    // 1. Locomotion & Stance (guard lower-body actions when legs are cropped off-frame at a desk!)
    const lowerTracked = avatar.lowerBodyTracked !== false;
    const bothFeetOff = lowerTracked && minFootY > 0.13 && hips.y > this.standingHipY + 0.07;
    const isCrouching = lowerTracked && hips.y < this.standingHipY * 0.8 && minFootY < 0.14;
    const isAirborne = bothFeetOff;

    let locomotion: BodyLocomotionState = "idle";
    if (isAirborne) {
      locomotion = pelvisVy > 0.45 ? "jumping" : "airborne";
      if (!this.wasAirborne) {
        this.emitEvent("jump", 0.93, timestampMs, 550);
      }
      activeActions.push("jump");
      this.wasAirborne = true;
    } else {
      if (this.wasAirborne) {
        this.wasAirborne = false;
        this.landedAtMs = timestampMs;
      }
      if (timestampMs - this.landedAtMs < 220) {
        locomotion = "landing";
      } else if (isCrouching) {
        const kneeLow = Math.abs((j.leftLowerLeg?.y ?? 0.45) - hips.y) < 0.22;
        locomotion = kneeLow ? "sitting" : "crouching";
      } else if (lowerTracked && horizSpeed > 1.6) {
        locomotion = "running";
      } else if (lowerTracked && Math.abs(pelvisVx) > 0.34 && Math.abs(pelvisVx) > Math.abs(pelvisVz) * 1.45) {
        locomotion = "strafing";
      } else if (
        lowerTracked &&
        (horizSpeed > 0.22 || (maxFootY > 0.14 && (lFootSpeed > 0.55 || rFootSpeed > 0.55)))
      ) {
        locomotion = "walking";
      }
    }

    // 2. Squat detection (held hip drop)
    if (isCrouching) {
      if (this.squatStartedMs === null) this.squatStartedMs = timestampMs;
      if (timestampMs - this.squatStartedMs >= 100) {
        activeActions.push("squat");
        this.emitEvent("squat", 0.9, timestampMs, 650);
      }
    } else {
      this.squatStartedMs = null;
    }

    // 3. Raise Both Hands
    const bothHandsHigh = leftHand.y > head.y + 0.06 && rightHand.y > head.y + 0.06;
    if (bothHandsHigh) {
      if (this.raiseBothStartedMs === null) this.raiseBothStartedMs = timestampMs;
      if (timestampMs - this.raiseBothStartedMs >= 120) {
        activeActions.push("raise-both-hands");
        this.emitEvent("raise-both-hands", 0.92, timestampMs, 800);
      }
    } else {
      this.raiseBothStartedMs = null;
    }

    // 4. Wave Left / Wave Right (hand above shoulder + >=2 horizontal direction reversals in last 900ms)
    const detectWave = (side: "left" | "right"): boolean => {
      const handNow = side === "left" ? leftHand : rightHand;
      const shNow = side === "left" ? leftShoulder : rightShoulder;
      if (handNow.y < shNow.y - 0.02) return false;
      const windowSamples = this.history.filter((s) => timestampMs - s.tMs <= 950);
      if (windowSamples.length < 6) return false;
      let reversals = 0;
      let lastSign = 0;
      let totalTravel = 0;
      for (let i = 1; i < windowSamples.length; i++) {
        const curX = side === "left" ? windowSamples[i].leftHand.x : windowSamples[i].rightHand.x;
        const prevX = side === "left" ? windowSamples[i - 1].leftHand.x : windowSamples[i - 1].rightHand.x;
        const dx = curX - prevX;
        totalTravel += Math.abs(dx);
        if (Math.abs(dx) < 0.018) continue;
        const sign = dx > 0 ? 1 : -1;
        if (lastSign !== 0 && sign !== lastSign) reversals++;
        lastSign = sign;
      }
      return reversals >= 2 && totalTravel > 0.24;
    };
    if (detectWave("left")) {
      activeActions.push("wave-left");
      this.emitEvent("wave-left", 0.89, timestampMs, 750);
    }
    if (detectWave("right")) {
      activeActions.push("wave-right");
      this.emitEvent("wave-right", 0.89, timestampMs, 750);
    }

    // 5. Clap (two hands rapidly converging within 17cm)
    const handDistNow = vec3Dist(leftHand, rightHand);
    const handDistPrev = vec3Dist(ref.leftHand, ref.rightHand);
    const handClosingSpeed = (handDistPrev - handDistNow) / winDt;
    if (handDistNow < 0.17 && handClosingSpeed > 0.55) {
      activeActions.push("clap");
      this.emitEvent("clap", 0.91, timestampMs, 450);
    }

    // 6. Swipe Left / Swipe Right (fast lateral arm sweep across torso)
    const checkSwipe = (vel: Vec3, speed: number) => {
      const vx = vel.x / winDt;
      if (speed > 1.35 && Math.abs(vx) > 1.25 && Math.abs(vx) > Math.abs(vel.y / winDt) * 1.4) {
        if (vx < 0) {
          activeActions.push("swipe-left");
          this.emitEvent("swipe-left", 0.86, timestampMs, 500);
        } else {
          activeActions.push("swipe-right");
          this.emitEvent("swipe-right", 0.86, timestampMs, 500);
        }
      }
    };
    if (!activeActions.includes("wave-left") && !activeActions.includes("wave-right")) {
      checkSwipe(lHandVel, lHandSpeed);
      checkSwipe(rHandVel, rHandSpeed);
    }

    // 7. Punch (fast forward/wall-directed arm thrust)
    const checkPunch = (shoulder: Vec3, hand: Vec3, vel: Vec3, speed: number): boolean => {
      const armReach = vec3Dist(shoulder, hand);
      const vz = Math.abs(vel.z / winDt);
      return armReach > 0.46 && speed > 1.75 && vz > 1.2;
    };
    if (
      checkPunch(leftShoulder, leftHand, lHandVel, lHandSpeed) ||
      checkPunch(rightShoulder, rightHand, rHandVel, rHandSpeed)
    ) {
      activeActions.push("punch");
      this.emitEvent("punch", 0.87, timestampMs, 450);
    }

    // 8. Kick (one foot raised high & moving fast while the other supports — requires visible legs)
    const kickLeft = lowerTracked && leftFoot.y > 0.34 && rightFoot.y < 0.16 && lFootSpeed > 1.0;
    const kickRight = lowerTracked && rightFoot.y > 0.34 && leftFoot.y < 0.16 && rFootSpeed > 1.0;
    if (kickLeft || kickRight) {
      activeActions.push("kick");
      this.emitEvent("kick", 0.88, timestampMs, 550);
    }

    // 9. Spin 360 (continuous unwrapped yaw accumulation >= 300 deg within ~2.5s)
    const spinStart = this.history.find((s) => timestampMs - s.tMs <= 2600);
    if (spinStart && Math.abs(avatar.turnYawDeg - spinStart.turnYawDeg) >= 300) {
      activeActions.push("spin-360");
      this.emitEvent("spin-360", 0.94, timestampMs, 1200);
    }

    // 10. Bow (torso pitched forward significantly while feet planted)
    const torsoForward = Math.hypot(head.x - hips.x, head.z - hips.z);
    const torsoHeightDrop = this.standingHeadY - head.y;
    if (!isCrouching && !isAirborne && torsoForward > 0.28 && torsoHeightDrop > 0.18) {
      activeActions.push("bow");
      this.emitEvent("bow", 0.85, timestampMs, 900);
    }

    // 11. Point-at-wall & Touch-wall (3D arm ray -> calibrated projector wall UV)
    let wallCursor: SpatialBodyActionState["wallCursor"] = null;
    const evalPointArm = (
      handLabel: "Left" | "Right",
      shoulder: Vec3,
      elbow: Vec3,
      hand: Vec3,
    ) => {
      const armLen = vec3Dist(shoulder, hand);
      if (armLen < 0.36 || hand.y < hips.y + 0.05) return null;
      // Blend shoulder->hand and elbow->hand for crisp aim stability
      const dir = vec3Normalize({
        x: (hand.x - shoulder.x) * 0.55 + (hand.x - elbow.x) * 0.45,
        y: (hand.y - shoulder.y) * 0.55 + (hand.y - elbow.y) * 0.45,
        z: (hand.z - shoulder.z) * 0.55 + (hand.z - elbow.z) * 0.45,
      });
      const hit = pointRayToWallUv(hand, dir, cal);
      if (!hit || !hit.inBounds) return null;
      return {
        u: Number(hit.u.toFixed(4)),
        v: Number(hit.v.toFixed(4)),
        distanceM: hit.distanceM,
        hand: handLabel,
        confidence: Number(Math.min(1, armLen / 0.55).toFixed(2)),
      };
    };

    const rAim = evalPointArm("Right", rightShoulder, rightElbow, rightHand);
    const lAim = evalPointArm("Left", leftShoulder, leftElbow, leftHand);
    wallCursor =
      rAim && lAim
        ? rAim.confidence >= lAim.confidence
          ? rAim
          : lAim
        : rAim ?? lAim;

    if (wallCursor) {
      activeActions.push("point-at-wall");
      if (wallCursor.distanceM < 0.18) {
        activeActions.push("touch-wall");
        this.emitEvent("touch-wall", 0.94, timestampMs, 450, {
          wallUv: { x: wallCursor.u, y: wallCursor.v },
        });
      }
    }

    // 12. Hold-Prop (linked to HOI objects[].heldBySubjectId)
    if (objects && objects.length > 0) {
      const held = objects.find(
        (o) =>
          o.heldBySubjectId &&
          (!avatar.subjectTrackId || o.heldBySubjectId === avatar.subjectTrackId),
      );
      if (held) {
        activeActions.push("hold-prop");
        if (this.lastPropLabel !== held.label) {
          this.lastPropLabel = held.label;
          this.emitEvent("hold-prop", Math.max(0.7, held.score), timestampMs, 700, {
            objectLabel: held.label,
          });
        }
      } else {
        this.lastPropLabel = null;
      }
    }

    let stance: SpatialBodyActionState["stance"] = "standing";
    if (isAirborne) stance = "airborne";
    else if (locomotion === "sitting") stance = "sitting";
    else if (isCrouching) stance = "crouching";
    else if (bothHandsHigh) stance = "arms-raised";
    else if (torsoForward > 0.22) stance = "leaning";
    else if (!lowerTracked) stance = "sitting";

    return {
      locomotion,
      stance,
      activeActions,
      events: [...this.events],
      wallCursor,
      neuralAction: neuralAction ?? null,
      engineId: neuralAction ? neuralAction.engineId : "sdk:body-action-engine",
    };
  }
}
