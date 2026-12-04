import { describe, expect, it } from "vitest";
import { type SpatialHand, type SpatialLandmark } from "../protocol";
import {
  computePalmFacing,
  extractHandAnatomy,
  handVisibilityAllZero,
  isIndexPointAnatomy,
  isOpenPalmAnatomy,
  isTrueFourFingerFist,
  remapPointerCoordinates,
} from "./hand-anatomy";

function buildArticulatedHand(opts: {
  cx?: number;
  cy?: number;
  scale?: number;
  handedness?: "Left" | "Right";
  engineId?: string;
  mirrored?: boolean;
  backOfHand?: boolean;
  indexStraight?: boolean;
  middleStraight?: boolean;
  ringStraight?: boolean;
  pinkyStraight?: boolean;
  pinchFactor?: number; // 0 = touching, 1 = wide open
  foreshortenTowardCamera?: boolean;
}): SpatialHand {
  const {
    cx = 0.5,
    cy = 0.5,
    scale = 0.14,
    handedness = "Right",
    engineId = "browser:mediapipe-hands",
    mirrored = true,
    backOfHand = false,
    indexStraight = true,
    middleStraight = false,
    ringStraight = false,
    pinkyStraight = false,
    pinchFactor = 0.9,
    foreshortenTowardCamera = false,
  } = opts;

  const isPhysRight =
    engineId === "browser:mediapipe-hands" || engineId === "browser:mediapipe-gesture"
      ? handedness === "Left"
      : handedness === "Right";
  // Expected horizontal sign of indexMcp relative to pinkyMcp for palm facing camera:
  // In mirrored view, physical right palm has indexMcp LEFT of pinkyMcp (-1)
  const palmSign = (isPhysRight ? -1 : 1) * (mirrored ? 1 : -1) * (backOfHand ? -1 : 1);

  const lms: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const world: SpatialLandmark[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));

  // Wrist
  lms[0] = { x: cx, y: cy + scale * 0.9, z: 0 };
  world[0] = { x: 0, y: 0.08, z: 0 };

  // MCP knuckles
  const mcpOffsets = [
    { idx: 5, xOff: palmSign * 0.32, yOff: 0.0 },
    { idx: 9, xOff: palmSign * 0.08, yOff: -0.04 },
    { idx: 13, xOff: -palmSign * 0.14, yOff: -0.01 },
    { idx: 17, xOff: -palmSign * 0.34, yOff: 0.05 },
  ];

  const states = [indexStraight, middleStraight, ringStraight, pinkyStraight];
  for (let f = 0; f < 4; f++) {
    const { idx: mcpIdx, xOff, yOff } = mcpOffsets[f];
    const straight = states[f];
    const mx = cx + xOff * scale;
    const my = cy + yOff * scale;
    lms[mcpIdx] = { x: mx, y: my, z: 0 };
    world[mcpIdx] = { x: xOff * 0.08, y: yOff * 0.08, z: 0 };

    if (straight) {
      if (foreshortenTowardCamera && f === 0) {
        // Finger pointing straight AT camera: 2D collapses dramatically, 3D extends cleanly along -Z!
        lms[mcpIdx + 1] = { x: mx, y: my - scale * 0.08, z: -0.03 };
        lms[mcpIdx + 2] = { x: mx, y: my - scale * 0.14, z: -0.06 };
        lms[mcpIdx + 3] = { x: mx, y: my - scale * 0.18, z: -0.09 };
        world[mcpIdx + 1] = { x: xOff * 0.08, y: yOff * 0.08 - 0.008, z: -0.035 };
        world[mcpIdx + 2] = { x: xOff * 0.08, y: yOff * 0.08 - 0.014, z: -0.062 };
        world[mcpIdx + 3] = { x: xOff * 0.08, y: yOff * 0.08 - 0.018, z: -0.085 };
      } else {
        lms[mcpIdx + 1] = { x: mx, y: my - scale * 0.36, z: 0 };
        lms[mcpIdx + 2] = { x: mx, y: my - scale * 0.64, z: 0 };
        lms[mcpIdx + 3] = { x: mx, y: my - scale * 0.92, z: 0 };
        world[mcpIdx + 1] = { x: xOff * 0.08, y: yOff * 0.08 - 0.035, z: 0 };
        world[mcpIdx + 2] = { x: xOff * 0.08, y: yOff * 0.08 - 0.062, z: 0 };
        world[mcpIdx + 3] = { x: xOff * 0.08, y: yOff * 0.08 - 0.086, z: 0 };
      }
    } else {
      // Curled tight into palm (PIP bends forward, DIP & TIP fold back toward wrist)
      lms[mcpIdx + 1] = { x: mx, y: my - scale * 0.12, z: -0.02 };
      lms[mcpIdx + 2] = { x: mx, y: my + scale * 0.16, z: -0.03 };
      lms[mcpIdx + 3] = { x: mx, y: my + scale * 0.36, z: -0.01 };
      world[mcpIdx + 1] = { x: xOff * 0.08, y: yOff * 0.08 - 0.015, z: -0.028 };
      world[mcpIdx + 2] = { x: xOff * 0.08, y: yOff * 0.08 + 0.014, z: -0.032 };
      world[mcpIdx + 3] = { x: xOff * 0.08, y: yOff * 0.08 + 0.036, z: -0.01 };
    }
  }

  // Thumb
  const idxTip = lms[8];
  const idxTipW = world[8];
  lms[1] = { x: cx + palmSign * scale * 0.36, y: cy + scale * 0.52, z: 0 };
  lms[2] = { x: cx + palmSign * scale * 0.52, y: cy + scale * 0.28, z: 0 };
  lms[3] = { x: cx + palmSign * scale * 0.56, y: cy + scale * 0.05, z: 0 };
  lms[4] = {
    x: idxTip.x + palmSign * scale * (0.1 + pinchFactor * 0.85),
    y: idxTip.y + scale * (0.04 + pinchFactor * 0.3),
    z: 0,
  };
  world[1] = { x: palmSign * 0.03, y: 0.045, z: 0 };
  world[2] = { x: palmSign * 0.045, y: 0.02, z: 0 };
  world[3] = { x: palmSign * 0.05, y: 0.0, z: 0 };
  world[4] = {
    x: idxTipW.x + palmSign * (0.004 + pinchFactor * 0.078),
    y: idxTipW.y + (0.002 + pinchFactor * 0.022),
    z: idxTipW.z,
  };

  return {
    id: "test-hand",
    handedness,
    score: 0.96,
    landmarks: lms,
    worldLandmarks: engineId === "backend:apple-vision-hands" ? undefined : world,
    pinchDistance: Math.hypot(lms[4].x - lms[8].x, lms[4].y - lms[8].y),
    openness: 0.2, // intentionally low legacy openness to prove v2 ignores stale mean openness!
    palmCenter: { x: cx, y: cy + scale * 0.2 },
    indexTip: { x: lms[8].x, y: lms[8].y },
    scaleNorm: scale * 0.9,
    engineId,
  };
}

describe("hand-anatomy 3D/2D biomechanics & chirality contract", () => {
  it("never misclassifies Index Pointing as a Fist (even when foreshortened toward camera!)", () => {
    const standardPoint = buildArticulatedHand({
      indexStraight: true,
      middleStraight: false,
      ringStraight: false,
      pinkyStraight: false,
      pinchFactor: 0.85,
    });
    const a1 = extractHandAnatomy(standardPoint, { aspectRatio: 16 / 9, mirrored: true });
    expect(a1.fingerCurls.index).toBeLessThan(0.25);
    expect(a1.fingerCurls.middle).toBeGreaterThan(0.65);
    expect(a1.fingerCurls.ring).toBeGreaterThan(0.65);
    expect(a1.fingerCurls.pinky).toBeGreaterThan(0.65);
    expect(isIndexPointAnatomy(a1)).toBe(true);
    expect(isTrueFourFingerFist(a1)).toBe(false);

    // Foreshortened straight-at-camera point using 3D worldLandmarks
    const foreshortenedPoint = buildArticulatedHand({
      indexStraight: true,
      middleStraight: false,
      ringStraight: false,
      pinkyStraight: false,
      foreshortenTowardCamera: true,
    });
    const a2 = extractHandAnatomy(foreshortenedPoint, { aspectRatio: 16 / 9, mirrored: true });
    expect(a2.fingerCurls.index).toBeLessThan(0.32);
    expect(isIndexPointAnatomy(a2)).toBe(true);
    expect(isTrueFourFingerFist(a2)).toBe(false);

    // True 4-finger fist
    const fist = buildArticulatedHand({
      indexStraight: false,
      middleStraight: false,
      ringStraight: false,
      pinkyStraight: false,
      pinchFactor: 0.25,
    });
    const a3 = extractHandAnatomy(fist, { aspectRatio: 16 / 9, mirrored: true });
    expect(isTrueFourFingerFist(a3)).toBe(true);
    expect(isIndexPointAnatomy(a3)).toBe(false);
  });

  it("computes scale-invariant pinchRatio identically across 0.5x, 1.0x, and 2.5x camera distances", () => {
    const ratios = [0.07, 0.14, 0.35].map((scale) => {
      const h = buildArticulatedHand({
        scale,
        engineId: "backend:apple-vision-hands", // test 2D scale invariance too!
        indexStraight: true,
        middleStraight: true,
        ringStraight: true,
        pinkyStraight: true,
        pinchFactor: 0.15,
      });
      return extractHandAnatomy(h, { aspectRatio: 16 / 9, mirrored: true }).pinchRatio;
    });
    expect(Math.abs(ratios[0] - ratios[1])).toBeLessThan(0.05);
    expect(Math.abs(ratios[1] - ratios[2])).toBeLessThan(0.05);
  });

  it("normalizes palmFacing consistently across MediaPipe Hands/Gestures/Python, Apple Vision, and RTMW3D under mirrored & unmirrored views", () => {
    const engines = [
      "browser:mediapipe-hands",
      "browser:mediapipe-gesture",
      "backend:mediapipe-hands",
      "backend:apple-vision-hands",
      "backend:rtmw3d",
    ] as const;

    for (const engineId of engines) {
      for (const mirrored of [true, false]) {
        for (const handedness of ["Left", "Right"] as const) {
          const palmHand = buildArticulatedHand({
            engineId,
            handedness,
            mirrored,
            backOfHand: false,
            indexStraight: true,
            middleStraight: true,
            ringStraight: true,
            pinkyStraight: true,
          });
          const dorsalHand = buildArticulatedHand({
            engineId,
            handedness,
            mirrored,
            backOfHand: true,
            indexStraight: true,
            middleStraight: true,
            ringStraight: true,
            pinkyStraight: true,
          });

          const palmFacing = computePalmFacing(palmHand, 16 / 9, mirrored);
          const dorsalFacing = computePalmFacing(dorsalHand, 16 / 9, mirrored);
          expect(palmFacing, `${engineId} ${handedness} mirrored=${mirrored} palm`).toBeGreaterThan(0.25);
          expect(dorsalFacing, `${engineId} ${handedness} mirrored=${mirrored} back`).toBeLessThan(-0.25);

          const palmAnat = extractHandAnatomy(palmHand, { aspectRatio: 16 / 9, mirrored });
          const dorsalAnat = extractHandAnatomy(dorsalHand, { aspectRatio: 16 / 9, mirrored });
          expect(isOpenPalmAnatomy(palmAnat, true)).toBe(true);
          expect(isOpenPalmAnatomy(dorsalAnat, true)).toBe(false);
        }
      }
    }
  });

  it("remaps ergonomic Comfort-Box onto full [0..1] screen edges and gates resting hands below restZoneBottomY", () => {
    const topLeft = remapPointerCoordinates({ x: 0.16, y: 0.16 }, "comfort-box");
    const bottomRight = remapPointerCoordinates({ x: 0.84, y: 0.78 }, "comfort-box");
    expect(topLeft.x).toBeCloseTo(0, 2);
    expect(topLeft.y).toBeCloseTo(0, 2);
    expect(bottomRight.x).toBeCloseTo(1, 2);
    expect(bottomRight.y).toBeCloseTo(1, 2);

    const restingHand = buildArticulatedHand({ cy: 0.88, scale: 0.1 });
    const restAnat = extractHandAnatomy(restingHand, { restZoneBottomY: 0.86 });
    expect(restAnat.inRestZone).toBe(true);
    expect(restAnat.inComfortZone).toBe(false);
  });

  it("fuses 2D pad contact under MediaPipe 3D phantom Z error while still rejecting foreshortened camera-pointing", () => {
    // 1. Real pad-to-pad pinch facing camera with +3.0cm phantom monocular Z error in worldLandmarks
    const zBiasedPinch = buildArticulatedHand({
      engineId: "browser:mediapipe-hands",
      indexStraight: true,
      middleStraight: true,
      ringStraight: true,
      pinkyStraight: true,
      pinchFactor: 0.05,
    });
    // Inject +3.0cm phantom Z depth error between thumb [4] and index [8] (raw isotropic dist3/scale ~ 0.42..0.48)
    zBiasedPinch.worldLandmarks![4] = {
      x: zBiasedPinch.worldLandmarks![8].x + 0.018,
      y: zBiasedPinch.worldLandmarks![8].y + 0.008,
      z: zBiasedPinch.worldLandmarks![8].z + 0.03,
    };
    const pinchAnat = extractHandAnatomy(zBiasedPinch, { aspectRatio: 16 / 9, mirrored: true });
    expect(pinchAnat.pinchRatio).toBeLessThan(0.36);

    // 2. Foreshortened index finger pointing straight AT camera over thumb (large real 3D Z gap ~8.5cm)
    const straightAtCam = buildArticulatedHand({
      engineId: "browser:mediapipe-hands",
      indexStraight: true,
      middleStraight: false,
      ringStraight: false,
      pinkyStraight: false,
      pinchFactor: 0.05,
      foreshortenTowardCamera: true,
    });
    // Thumb stays back near palm plane (z = 0) while index tip projects -8.5cm toward camera
    straightAtCam.worldLandmarks![4] = {
      x: straightAtCam.worldLandmarks![8].x + 0.005,
      y: straightAtCam.worldLandmarks![8].y + 0.005,
      z: 0,
    };
    straightAtCam.worldLandmarks![3] = {
      x: straightAtCam.worldLandmarks![8].x + 0.01,
      y: straightAtCam.worldLandmarks![8].y + 0.02,
      z: 0,
    };
    const pointAnat = extractHandAnatomy(straightAtCam, { aspectRatio: 16 / 9, mirrored: true });
    // Must NOT false-trigger pinch when Z separation is genuinely foreshortened!
    expect(pointAnat.pinchRatio).toBeGreaterThan(0.42);
  });

  it("handles oblique-angle real pinches cleanly without trapping at the old 0.32 palmFacing cliff", () => {
    const obliquePinch = buildArticulatedHand({
      engineId: "browser:mediapipe-hands",
      indexStraight: true,
      middleStraight: true,
      ringStraight: true,
      pinkyStraight: true,
      pinchFactor: 0.02,
    });
    // Rotate palm slightly sideways so |palmFacing| ~ 0.18 (below old 0.32 cliff, above new 0.12 floor)
    obliquePinch.landmarks[5].x = obliquePinch.landmarks[0].x - 0.016;
    obliquePinch.landmarks[17].x = obliquePinch.landmarks[0].x + 0.016;
    // Small 2.2cm monocular Z noise
    obliquePinch.worldLandmarks![4] = {
      x: obliquePinch.worldLandmarks![8].x + 0.012,
      y: obliquePinch.worldLandmarks![8].y + 0.004,
      z: obliquePinch.worldLandmarks![8].z + 0.022,
    };
    const anat = extractHandAnatomy(obliquePinch, { aspectRatio: 16 / 9, mirrored: true });
    expect(anat.pinchRatio).toBeLessThan(0.38);
  });

  it("anchors palm-forward pinches to crisp 2D pad contact despite large MediaPipe 3D Z hallucination (IMG_7850 F1583/F1660) without shrinking open soft palms (F1498)", () => {
    // 1. Curled palm-forward pinch with large phantom monocular dz = 0.65 (MediaPipe hallucination on touching pads)
    const curledPinch = buildArticulatedHand({
      engineId: "backend:mediapipe-hands",
      indexStraight: false,
      middleStraight: true,
      ringStraight: true,
      pinkyStraight: true,
      pinchFactor: 0.06,
    });
    // Curl index tip closer to wrist in 3D (fingerStraightness ~ 1.25) while injecting huge +6.2cm phantom Z gap
    curledPinch.worldLandmarks![8] = {
      ...curledPinch.worldLandmarks![8],
      y: curledPinch.worldLandmarks![5].y - 0.03,
      z: -0.055,
    };
    curledPinch.worldLandmarks![4] = {
      ...curledPinch.worldLandmarks![4],
      z: 0.008,
    };
    const pinchAnat = extractHandAnatomy(curledPinch, { aspectRatio: 16 / 9, mirrored: true });
    expect(pinchAnat.pinchRatio).toBeLessThan(0.22);

    // 2. Relaxed open soft palm (2D ratio ~0.44): noisy smaller 3D world distance MUST NOT shrink it toward false pinch!
    const softPalm = buildArticulatedHand({
      engineId: "backend:mediapipe-hands",
      indexStraight: true,
      middleStraight: true,
      ringStraight: true,
      pinkyStraight: true,
      pinchFactor: 0.44,
    });
    // Artificially shrink 3D thumb-index distance to 0.025m while 2D image plane clearly shows open palm
    softPalm.worldLandmarks![4] = {
      x: softPalm.worldLandmarks![8].x + 0.02,
      y: softPalm.worldLandmarks![8].y + 0.01,
      z: softPalm.worldLandmarks![8].z,
    };
    const softAnat = extractHandAnatomy(softPalm, { aspectRatio: 16 / 9, mirrored: true });
    expect(softAnat.pinchRatio).toBeGreaterThan(0.32);
  });
});

/** Browser MediaPipe's hand model leaves visibility at 0 on every joint of every frame. */
function asBrowserMediaPipe(hand: SpatialHand): SpatialHand {
  return { ...hand, landmarks: hand.landmarks.map((lm) => ({ ...lm, visibility: 0 })) };
}

describe("pinch ratio when the hand model doesn't report visibility (calibration ignoreAllZeroVisibility)", () => {
  const opts = { aspectRatio: 16 / 9, mirrored: true };
  // Curled pinch, back of the hand to the camera, pads touching in the image, with the phantom depth gap
  // MediaPipe puts between touching pads (the drag misses in tracker/gym/sky-navigation, 79–99 s).
  function backFacingCurledPinch(): SpatialHand {
    const hand = buildArticulatedHand({
      engineId: "browser:mediapipe-hands",
      handedness: "Left",
      backOfHand: true,
      indexStraight: false,
      middleStraight: false,
      ringStraight: false,
      pinkyStraight: false,
      pinchFactor: 0.04,
    });
    hand.worldLandmarks![4] = { ...hand.worldLandmarks![8], x: hand.worldLandmarks![8].x + 0.004, z: hand.worldLandmarks![8].z + 0.06 };
    return asBrowserMediaPipe(hand);
  }

  it("spots a hand whose joints all say 0, and nothing else", () => {
    const hand = backFacingCurledPinch();
    expect(handVisibilityAllZero(hand)).toBe(true);
    expect(handVisibilityAllZero({ ...hand, landmarks: hand.landmarks.map(({ visibility: _v, ...lm }) => lm) })).toBe(false);
    const oneSeen = { ...hand, landmarks: hand.landmarks.map((lm, i) => (i === 9 ? { ...lm, visibility: 0.9 } : lm)) };
    expect(handVisibilityAllZero(oneSeen)).toBe(false);
  });

  it("off (default): reads the joints as hidden and judges the pinch on depth alone, so it misses", () => {
    const hand = backFacingCurledPinch();
    const anat = extractHandAnatomy(hand, opts);
    expect(Math.abs(anat.palmFacing)).toBeGreaterThanOrEqual(0.3);
    expect(anat.pinchRatio).toBeGreaterThan(0.3);
  });

  it("on: the touching pads in the image decide, so it's a pinch", () => {
    const anat = extractHandAnatomy(backFacingCurledPinch(), { ...opts, ignoreAllZeroVisibility: true });
    expect(anat.pinchRatio).toBeLessThan(0.2);
  });

  it("on: a rig that reports real visibility is unchanged (a hidden fingertip stays hidden)", () => {
    const hand = backFacingCurledPinch();
    const reported = { ...hand, landmarks: hand.landmarks.map((lm, i) => ({ ...lm, visibility: i === 4 ? 0 : 0.9 })) };
    expect(extractHandAnatomy(reported, { ...opts, ignoreAllZeroVisibility: true }).pinchRatio).toBe(
      extractHandAnatomy(reported, opts).pinchRatio,
    );
  });

  it("pointingNeedsStraightFinger: a curled pinch whose depth gap jumps on one frame stays a pinch", () => {
    // The single-frame spikes that dropped rescued pinches (82.25 s, 84.04 s): depth gap over 0.82 hand widths, finger curled.
    const spike = backFacingCurledPinch();
    spike.worldLandmarks![4] = { ...spike.worldLandmarks![4], z: spike.worldLandmarks![8].z + 0.08 };
    const vis = { ...opts, ignoreAllZeroVisibility: true };
    expect(extractHandAnatomy(spike, vis).pinchRatio).toBeGreaterThan(0.3);
    expect(extractHandAnatomy(spike, { ...vis, pointingNeedsStraightFinger: true }).pinchRatio).toBeLessThan(0.2);
  });

  it("on: still refuses a finger pointing straight at the camera, and an open soft palm", () => {
    const point = buildArticulatedHand({ engineId: "browser:mediapipe-hands", indexStraight: true, pinchFactor: 0.05, foreshortenTowardCamera: true });
    point.worldLandmarks![4] = { x: point.worldLandmarks![8].x + 0.005, y: point.worldLandmarks![8].y + 0.005, z: 0 };
    point.worldLandmarks![3] = { x: point.worldLandmarks![8].x + 0.01, y: point.worldLandmarks![8].y + 0.02, z: 0 };
    expect(extractHandAnatomy(asBrowserMediaPipe(point), { ...opts, ignoreAllZeroVisibility: true }).pinchRatio).toBeGreaterThan(0.42);
    expect(
      extractHandAnatomy(asBrowserMediaPipe(point), { ...opts, ignoreAllZeroVisibility: true, pointingNeedsStraightFinger: true }).pinchRatio,
    ).toBeGreaterThan(0.42);

    const soft = buildArticulatedHand({ engineId: "browser:mediapipe-hands", indexStraight: true, middleStraight: true, ringStraight: true, pinkyStraight: true, pinchFactor: 0.44 });
    soft.worldLandmarks![4] = { x: soft.worldLandmarks![8].x + 0.02, y: soft.worldLandmarks![8].y + 0.01, z: soft.worldLandmarks![8].z };
    expect(extractHandAnatomy(asBrowserMediaPipe(soft), { ...opts, ignoreAllZeroVisibility: true }).pinchRatio).toBeGreaterThan(0.32);
  });
});
