/**
 * Programmatic IN/OUT Boundary Matcher, Cross-Scenario Suite Aggregator & Model Ranker.
 *
 * Compares Ideal ground-truth gesture intervals (`gesture_timeline.json` v1.1 or
 * Dataset Vault `timeline.json` v2.0) directly against Actual programmatic status-stream
 * intervals recorded at exact `videoTimeSec` (`0.000s .. durationSec`) — eliminating
 * frame-by-frame visual guessing on reruns and enabling multi-video (N=5+) cross-scenario
 * ranking across candidate tracking models and configurations.
 */

export const SCORER_VERSION = "2.0.0";

export const SCORING_WEIGHTS = Object.freeze({
  falseSelectPenalty: 1.5,
  maxFalseSelectPenalty: 18,
  spuriousEventPenalty: 2.0,
  maxSpuriousEventPenalty: 12,
  flickerPenalty: 1.2,
  maxFlickerPenalty: 10,
  uiFlashPenalty: 2.0,
  maxUiFlashPenalty: 8,
});

export const ACTIVE_GESTURE_STATES = new Set(["pinch", "double_pinch", "select", "deselect"]);
const CANONICAL_STATES = ["double_pinch", "pinch", "palm", "rest"];

/**
 * Evaluates frame-level Debounced/Strict/Lag-Aligned Macro F1, Soft-Palm Rejection,
 * 0H Dropout Rate, and Avg FPS directly from any `trace.json` + ground-truth timeline.
 */
export function evaluateFrameMetricsFromTrace(traceRows, gtJson) {
  const gtFrames = Array.isArray(gtJson?.frames) ? gtJson.frames : [];
  const segByIdx = new Map((gtJson?.segments || []).map((s) => [Number(s.index), s]));
  const firstWall = (Array.isArray(traceRows) ? traceRows : []).find(
    (r) => typeof r?.wallMs === "number" && Number.isFinite(r.wallMs),
  )?.wallMs ?? null;
  const timed = (Array.isArray(traceRows) ? traceRows : [])
    .map((r) => ({
      t: extractTraceTimeSec(r, firstWall),
      state: mapTraceRowToCanonicalState(r),
      fps: Number(r.fps || 0),
      handsCount: typeof r.handsCount === "number" ? r.handsCount : Array.isArray(r.hands) ? r.hands.length : 0,
    }))
    .filter((r) => typeof r.t === "number")
    .sort((a, b) => a.t - b.t);

  const avgFps =
    timed.length > 0
      ? Number((timed.reduce((s, r) => s + r.fps, 0) / timed.length).toFixed(1))
      : 0;

  if (gtFrames.length === 0 || timed.length === 0) {
    return { avgFps, totalGtFrames: gtFrames.length, strict: null, debounced: null, lagAligned: null, softPalmRejectionRate: 100 };
  }

  const truthArr = [];
  const nonSkew = [];
  for (const row of gtFrames) {
    const seg = segByIdx.get(Number(row[2])) || { state: "palm", intentRole: "primary" };
    truthArr.push(seg.state);
    nonSkew.push(seg.intentRole !== "transition_skew");
  }

  const alignPreds = (lagSec) => {
    const out = [];
    let ti = 0;
    for (let i = 0; i < gtFrames.length; i++) {
      const pts = Number(gtFrames[i][1]) + lagSec;
      while (ti + 1 < timed.length && timed[ti + 1].t <= pts) ti++;
      let best = timed[ti];
      if (ti + 1 < timed.length && Math.abs(timed[ti + 1].t - pts) + 0.004 < Math.abs(best.t - pts)) {
        best = timed[ti + 1];
      }
      out.push(best.state);
    }
    return out;
  };

  const scoreMask = (mask, lagSec = 0) => {
    const preds = alignPreds(lagSec);
    let total = 0;
    let exact = 0;
    let zeroHandDropFrames = 0;
    const perState = {};
    const f1s = [];
    for (const st of CANONICAL_STATES) {
      let tp = 0;
      let fp = 0;
      let fn = 0;
      let sup = 0;
      for (let i = 0; i < truthArr.length; i++) {
        if (mask && !mask[i]) continue;
        const t = truthArr[i];
        const p = preds[i];
        if (t === st) sup++;
        if (t === st && p === st) tp++;
        else if (t !== st && p === st) fp++;
        else if (t === st && p !== st) fn++;
      }
      const prec = tp + fp > 0 ? tp / (tp + fp) : sup === 0 ? 1 : 0;
      const rec = tp + fn > 0 ? tp / (tp + fn) : fp === 0 ? 1 : 0;
      const f1 = prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0;
      if (sup > 0) f1s.push(f1);
      perState[st] = {
        support: sup,
        precision: Number((prec * 100).toFixed(2)),
        recall: Number((rec * 100).toFixed(2)),
        f1: Number((f1 * 100).toFixed(2)),
      };
    }
    for (let i = 0; i < truthArr.length; i++) {
      if (mask && !mask[i]) continue;
      total++;
      if (preds[i] === "rest" && truthArr[i] !== "rest") zeroHandDropFrames++;
      if (truthArr[i] === preds[i]) exact++;
    }
    return {
      frameAccuracy: total ? Number(((exact / total) * 100).toFixed(2)) : 0,
      macroF1: f1s.length ? Number(((f1s.reduce((a, b) => a + b, 0) / f1s.length) * 100).toFixed(2)) : 0,
      zeroHandDropFrames,
      zeroHandDropRate: total ? Number(((zeroHandDropFrames / total) * 100).toFixed(2)) : 0,
      perState,
    };
  };

  const strict = scoreMask(null, 0);
  const debounced = scoreMask(nonSkew, 0);
  let bestLagMs = 0;
  let bestLagScore = debounced;
  for (let lagMs = 33; lagMs <= 264; lagMs += 33) {
    const s = scoreMask(nonSkew, lagMs / 1000);
    if (s.macroF1 > bestLagScore.macroF1 + 0.15) {
      bestLagMs = lagMs;
      bestLagScore = s;
    }
  }

  const pred0 = alignPreds(0);
  let spTotal = 0;
  let spPass = 0;
  let nearTotal = 0;
  let nearPass = 0;
  let flatTotal = 0;
  let flatPass = 0;
  let skewTotal = 0;
  let skewPass = 0;
  for (const ec of gtJson?.nuanceAudit?.edgeCases || []) {
    const a = Math.max(1, Number(ec.frame || 1));
    const b = Math.min(gtFrames.length, Number(ec.endFrame || ec.frame || a));
    if (ec.category === "soft_palm") {
      for (let f = a; f <= b; f++) {
        spTotal++;
        const t = truthArr[f - 1];
        const p = pred0[f - 1];
        if (t === "palm" ? p === "palm" || p === "rest" : p !== "double_pinch") spPass++;
      }
    } else if (ec.category === "near_contact_excluded") {
      for (let f = a; f <= b; f++) {
        nearTotal++;
        if (pred0[f - 1] === truthArr[f - 1]) nearPass++;
      }
    } else if (ec.category === "flat_pad_pinch") {
      for (let f = a; f <= b; f++) {
        flatTotal++;
        if (pred0[f - 1] === truthArr[f - 1]) flatPass++;
      }
    } else if (ec.category === "staggered_skew") {
      skewTotal++;
      let spuriousPan = false;
      for (let f = a; f <= b; f++) {
        if (pred0[f - 1] === "pinch") spuriousPan = true;
      }
      if (!spuriousPan) skewPass++;
    }
  }

  return {
    scorerVersion: SCORER_VERSION,
    avgFps,
    totalGtFrames: gtFrames.length,
    strict,
    debounced,
    lagAligned: { lagMs: bestLagMs, ...bestLagScore },
    softPalmRejectionRate: spTotal > 0 ? Number(((spPass / spTotal) * 100).toFixed(2)) : null,
    nearContactRejectionRate: nearTotal > 0 ? Number(((nearPass / nearTotal) * 100).toFixed(2)) : null,
    flatPadRecallRate: flatTotal > 0 ? Number(((flatPass / flatTotal) * 100).toFixed(2)) : null,
    skewStabilityScore: skewTotal > 0 ? Number(((skewPass / skewTotal) * 100).toFixed(2)) : null,
    nuanceCounts: {
      softPalmFrames: spTotal,
      nearContactFrames: nearTotal,
      flatPadFrames: flatTotal,
      skewEdges: skewTotal,
    },
  };
}

export function extractTraceTimeSec(row, firstWallMs = null) {
  if (typeof row?.videoTimeSec === "number" && Number.isFinite(row.videoTimeSec)) return Math.max(0, row.videoTimeSec);
  if (typeof row?.ptsSec === "number" && Number.isFinite(row.ptsSec)) return Math.max(0, row.ptsSec);
  if (typeof row?.tSec === "number" && Number.isFinite(row.tSec)) return Math.max(0, row.tSec);
  if (typeof row?.tMs === "number" && Number.isFinite(row.tMs)) return Math.max(0, row.tMs / 1000);
  if (typeof row?.wallMs === "number" && Number.isFinite(row.wallMs) && firstWallMs !== null) {
    return Math.max(0, (row.wallMs - firstWallMs) / 1000);
  }
  return null;
}

/**
 * True when a trace row is an actual pan (`grab-pan` / `pinch-drag` / `pan` channel),
 * as distinct from a held pinch that has not converted into a pan (`pinch-tap`).
 */
export function isRealPanRow(row) {
  const ctrl = row?.controls && typeof row.controls === "object" ? row.controls : {};
  const g = String(row?.gesture || ctrl.gesture || "").trim().toLowerCase();
  const ch = String(row?.activeChannel || ctrl.activeChannel || "").trim().toLowerCase();
  return g === "grab-pan" || g === "pinch-drag" || ch === "pan";
}

/**
 * True when a trace row is a held pinch (`pinch-tap` / `pinch-down`) that has not entered a pan.
 */
export function isHeldPinchRow(row) {
  if (isRealPanRow(row)) return false;
  const ctrl = row?.controls && typeof row.controls === "object" ? row.controls : {};
  const g = String(row?.gesture || ctrl.gesture || "").trim().toLowerCase();
  const ch = String(row?.activeChannel || ctrl.activeChannel || "").trim().toLowerCase();
  return (
    g === "pinch-tap" ||
    g === "pinch-down" ||
    (Boolean(ctrl.pinchActive) && ch !== "pan" && ch !== "grabthrow")
  );
}

/**
 * True when the live aim cursor is back on screen (matches Studio's reticle visibility:
 * not stuck in pinch/pan/zoom, not in cooldown or idle arming dwell, and pointer is non-null).
 */
export function isLiveAimCursorRow(row) {
  const ctrl = row?.controls && typeof row.controls === "object" ? row.controls : {};
  const g = String(row?.gesture || ctrl.gesture || "").trim().toLowerCase();
  const ch = String(row?.activeChannel || ctrl.activeChannel || "").trim().toLowerCase();
  if (
    isRealPanRow(row) ||
    isHeldPinchRow(row) ||
    Boolean(ctrl.pinchActive) ||
    Boolean(ctrl.twoHandScaleActive) ||
    g === "two-hand-scale" ||
    g === "two-hand-pinch" ||
    ch === "zoom"
  ) {
    return false;
  }
  const hasPointer =
    row?.pointerNorm !== null &&
    (typeof row?.pointerNorm?.x === "number" ||
      (row?.pointerNorm === undefined && typeof ctrl.pointerX === "number"));
  return hasPointer && (ch === "aim" || g === "point" || g === "open-palm");
}

function mapTraceRowToDetailedState(row) {
  const canonical = mapTraceRowToCanonicalState(row);
  if (canonical === "double_pinch") return "zoom";
  if (isRealPanRow(row)) return "drag";
  if (isHeldPinchRow(row)) return "pinch-hold";
  if (canonical === "palm") return "aim";
  return "rest";
}

/**
 * Normalizes a live trace row (real Chrome `trace.json`, Gym `live_trace.jsonl`, or offline `eval-footage.mjs`)
 * into canonical gesture state: `double_pinch | pinch | palm | rest`.
 */
export function mapTraceRowToCanonicalState(row) {
  if (typeof row?.pred === "string" && row.pred) return row.pred;
  if (typeof row?.predictedState === "string" && row.predictedState) return row.predictedState;
  const ctrl = row?.controls && typeof row.controls === "object" ? row.controls : {};
  const g = String(row?.gesture || ctrl.gesture || "").trim().toLowerCase();
  const ch = String(row?.activeChannel || ctrl.activeChannel || "").trim().toLowerCase();
  if (
    g === "two-hand-scale" ||
    g === "two-hand-pinch" ||
    g === "double_pinch" ||
    g === "double-pinch" ||
    ch === "zoom" ||
    Boolean(ctrl.twoHandScaleActive)
  ) {
    return "double_pinch";
  }
  if (
    g === "grab-pan" ||
    g === "pinch-drag" ||
    g === "pinch-tap" ||
    g === "pinch-down" ||
    g === "pinch-grab" ||
    g === "pinch" ||
    ch === "pan" ||
    ch === "grabthrow" ||
    Boolean(ctrl.pinchActive)
  ) {
    return "pinch";
  }
  const handsCount =
    typeof row?.handsCount === "number"
      ? row.handsCount
      : Array.isArray(row?.hands)
        ? row.hands.length
        : 0;
  if (
    g === "open-palm" ||
    g === "palm" ||
    g === "point" ||
    g === "relaxed-hand" ||
    g === "aim" ||
    g === "cursor" ||
    g === "hover" ||
    ch === "aim" ||
    (handsCount >= 1 && g !== "rest" && g !== "hands-rested")
  ) {
    return "palm";
  }
  return "rest";
}

/**
 * Extracts canonical Ideal IN/OUT segments from either `gesture_timeline.json` (v1.1)
 * or Dataset Vault `timeline.json` (v2.0).
 */
export function extractIdealSegments(gtJson) {
  const frames = Array.isArray(gtJson?.frames) ? gtJson.frames : [];
  const rawSegs = Array.isArray(gtJson?.segments) ? gtJson.segments : [];
  const fps = Number(gtJson?.video?.fps || gtJson?.meta?.fps || 29.97);
  const frameDurSec = fps > 0 ? 1 / fps : 1 / 30;

  // Build exact timestamp lookup per segment index from frame rows `[frameNum, ptsSec, segIdx, ...]`
  const segFrameBounds = new Map();
  for (let i = 0; i < frames.length; i++) {
    const row = frames[i];
    const fNum = Array.isArray(row) ? Number(row[0]) : Number(row?.frame ?? i + 1);
    const pts = Array.isArray(row) ? Number(row[1]) : Number(row?.ptsSec ?? row?.timeSec ?? (fNum - 1) * frameDurSec);
    const sIdx = Array.isArray(row) ? Number(row[2]) : Number(row?.segmentIndex ?? row?.segIdx ?? 0);
    if (!Number.isFinite(sIdx)) continue;
    const prev = segFrameBounds.get(sIdx);
    if (!prev) {
      segFrameBounds.set(sIdx, {
        inFrame: fNum,
        outFrame: fNum,
        inSec: pts,
        outSec: pts + frameDurSec,
        count: 1,
      });
    } else {
      if (fNum < prev.inFrame) prev.inFrame = fNum;
      if (fNum > prev.outFrame) prev.outFrame = fNum;
      if (pts < prev.inSec) prev.inSec = pts;
      if (pts + frameDurSec > prev.outSec) prev.outSec = pts + frameDurSec;
      prev.count++;
    }
  }

  const out = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const segIndex = Number(s.index ?? i + 1);
    const bounds = segFrameBounds.get(segIndex);
    const inSec = bounds ? bounds.inSec : Number(s.startTimeSec ?? s.startSec ?? (Number(s.startFrame || 1) - 1) * frameDurSec);
    const outSec = bounds ? bounds.outSec : Number(s.endTimeSec ?? s.endSec ?? Number(s.endFrame || 1) * frameDurSec);
    const inFrame = bounds ? bounds.inFrame : Number(s.startFrame ?? Math.round(inSec * fps) + 1);
    const outFrame = bounds ? bounds.outFrame : Number(s.endFrame ?? Math.round(outSec * fps));
    const state = String(s.state || "palm");
    const intentRole = String(s.intentRole || "primary");
    out.push({
      segIndex,
      id: `SEG-${String(segIndex).padStart(2, "0")}`,
      state,
      intentRole,
      idealInSec: Number(inSec.toFixed(3)),
      idealOutSec: Number(outSec.toFixed(3)),
      idealInFrame: inFrame,
      idealOutFrame: outFrame,
      durationMs: Math.round(Math.max(0, outSec - inSec) * 1000),
      frameCount: bounds?.count ?? Number(s.frameCount ?? Math.max(1, outFrame - inFrame + 1)),
    });
  }

  const durationSec =
    frames.length > 0
      ? Number(
          (
            (Array.isArray(frames[frames.length - 1])
              ? Number(frames[frames.length - 1][1])
              : Number(frames[frames.length - 1]?.ptsSec ?? 0)) + frameDurSec
          ).toFixed(3),
        )
      : out.length > 0
        ? out[out.length - 1].idealOutSec
        : 0;

  return { fps, durationSec, segments: out };
}

/**
 * Extracts Actual programmatic IN/OUT intervals directly from a live or offline trace
 * anchored to exact `videoTimeSec` (`0.000s .. durationSec`).
 *
 * Deduplicates identical `videoTimeSec` ticks (keeping the latest state for each unique video frame)
 * and records every contiguous interval of `double_pinch | pinch | palm | rest` plus discrete
 * `select` / `deselect` trigger events.
 */
export function extractActualSegmentsFromTrace(traceRows, opts = {}) {
  const defaultFrameDurSec = opts.fps > 0 ? 1 / opts.fps : 1 / 30;
  const firstWall = (Array.isArray(traceRows) ? traceRows : []).find(
    (r) => typeof r?.wallMs === "number" && Number.isFinite(r.wallMs),
  )?.wallMs ?? null;
  const valid = (Array.isArray(traceRows) ? traceRows : [])
    .map((r) => ({
      t: extractTraceTimeSec(r, firstWall),
      state: mapTraceRowToCanonicalState(r),
      detailedState: mapTraceRowToDetailedState(r),
      realPan: isRealPanRow(r),
      heldPinch: isHeldPinchRow(r),
      liveAimCursor: isLiveAimCursorRow(r),
      gesture: String(r.gesture || r.controls?.gesture || ""),
      label: r.connectionLabel ?? null,
      handsCount: typeof r.handsCount === "number" ? r.handsCount : Array.isArray(r.hands) ? r.hands.length : 0,
      selectSeq: Number(r.selectSeq ?? r.primaryTapSeq ?? 0),
      deselectSeq: Number(r.deselectSeq ?? r.dismissSeq ?? 0),
      selectedTargetName: r.selectedTargetName ?? null,
      fps: Number(r.fps ?? 0),
    }))
    .filter((r) => typeof r.t === "number")
    .sort((a, b) => a.t - b.t);

  if (valid.length === 0) {
    return {
      startVideoSec: 0,
      endVideoSec: 0,
      sampleCount: 0,
      segments: [],
      panSegments: [],
      pinchHoldSegments: [],
      detailedSegments: [],
      timedRows: [],
      selectEvents: [],
      deselectEvents: [],
    };
  }

  // Collapse identical timestamp rows (keeping latest emitted state on that exact video frame)
  const deduped = [];
  for (const row of valid) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.t - row.t) < 0.001) {
      deduped[deduped.length - 1] = row;
    } else {
      deduped.push(row);
    }
  }

  const selectEvents = [];
  const deselectEvents = [];
  let prevSel = deduped[0].selectSeq;
  let prevDesel = deduped[0].deselectSeq;
  for (const r of deduped) {
    if (r.selectSeq > prevSel) {
      selectEvents.push({
        tSec: Number(r.t.toFixed(3)),
        seq: r.selectSeq,
        label: r.label || "Depth Push · Select",
        target: r.selectedTargetName,
      });
      prevSel = r.selectSeq;
    }
    if (r.deselectSeq > prevDesel) {
      deselectEvents.push({
        tSec: Number(r.t.toFixed(3)),
        seq: r.deselectSeq,
      });
      prevDesel = r.deselectSeq;
    }
  }

  const segments = [];
  let cur = null;
  for (let i = 0; i < deduped.length; i++) {
    const r = deduped[i];
    const nextT = i + 1 < deduped.length ? deduped[i + 1].t : r.t + defaultFrameDurSec;
    const stepEnd = Math.min(nextT, r.t + Math.max(defaultFrameDurSec * 2.5, 0.085));
    if (!cur || cur.state !== r.state) {
      if (cur) segments.push(cur);
      cur = {
        index: segments.length + 1,
        state: r.state,
        actualInSec: Number(r.t.toFixed(3)),
        actualOutSec: Number(stepEnd.toFixed(3)),
        durationMs: Math.round(Math.max(0, stepEnd - r.t) * 1000),
        sampleCount: 1,
        labels: r.label ? [r.label] : [],
      };
    } else {
      cur.actualOutSec = Number(stepEnd.toFixed(3));
      cur.durationMs = Math.round(Math.max(0, cur.actualOutSec - cur.actualInSec) * 1000);
      cur.sampleCount++;
      if (r.label && !cur.labels.includes(r.label) && cur.labels.length < 4) {
        cur.labels.push(r.label);
      }
    }
  }
  if (cur) segments.push(cur);

  const buildFlagSegments = (pred, stateLabel) => {
    const out = [];
    let seg = null;
    for (let i = 0; i < deduped.length; i++) {
      const r = deduped[i];
      const nextT = i + 1 < deduped.length ? deduped[i + 1].t : r.t + defaultFrameDurSec;
      const stepEnd = Math.min(nextT, r.t + Math.max(defaultFrameDurSec * 2.5, 0.085));
      if (!pred(r)) {
        if (seg) {
          out.push(seg);
          seg = null;
        }
        continue;
      }
      if (!seg) {
        seg = {
          index: out.length + 1,
          state: stateLabel,
          actualInSec: Number(r.t.toFixed(3)),
          actualOutSec: Number(stepEnd.toFixed(3)),
          durationMs: Math.round(Math.max(0, stepEnd - r.t) * 1000),
          sampleCount: 1,
        };
      } else {
        seg.actualOutSec = Number(stepEnd.toFixed(3));
        seg.durationMs = Math.round(Math.max(0, seg.actualOutSec - seg.actualInSec) * 1000);
        seg.sampleCount++;
      }
    }
    if (seg) out.push(seg);
    return out;
  };

  const panSegments = buildFlagSegments((r) => r.realPan, "drag");
  const pinchHoldSegments = buildFlagSegments((r) => r.heldPinch, "pinch-hold");

  const detailedSegments = [];
  let curDet = null;
  for (let i = 0; i < deduped.length; i++) {
    const r = deduped[i];
    const nextT = i + 1 < deduped.length ? deduped[i + 1].t : r.t + defaultFrameDurSec;
    const stepEnd = Math.min(nextT, r.t + Math.max(defaultFrameDurSec * 2.5, 0.085));
    if (!curDet || curDet.state !== r.detailedState) {
      if (curDet) detailedSegments.push(curDet);
      curDet = {
        index: detailedSegments.length + 1,
        state: r.detailedState,
        actualInSec: Number(r.t.toFixed(3)),
        actualOutSec: Number(stepEnd.toFixed(3)),
      };
    } else {
      curDet.actualOutSec = Number(stepEnd.toFixed(3));
    }
  }
  if (curDet) detailedSegments.push(curDet);

  return {
    startVideoSec: Number(deduped[0].t.toFixed(3)),
    endVideoSec: Number((deduped[deduped.length - 1].t + defaultFrameDurSec).toFixed(3)),
    sampleCount: deduped.length,
    segments,
    panSegments,
    pinchHoldSegments,
    detailedSegments,
    timedRows: deduped,
    selectEvents,
    deselectEvents,
  };
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))));
  return Math.round(sorted[idx]);
}

function overlapSec(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/**
 * Matches every primary Ideal IN/OUT segment against programmatic Actual IN/OUT segments
 * on the exact same `[0.000s .. durationSec]` video timeline.
 */
export function matchIdealVsActualInOut(idealSpec, actualTimeline, opts = {}) {
  const toleranceSec = opts.boundarySearchPadSec ?? 0.35;
  const timingPassMs = opts.timingPassMs ?? 260;
  const primaryIdeal = idealSpec.segments.filter((s) => s.intentRole !== "transition_skew");
  const actualSegs = actualTimeline.segments || [];

  const matchedActualIds = new Set();
  const rows = [];

  for (const ideal of primaryIdeal) {
    const isActiveEvent = ACTIVE_GESTURE_STATES.has(ideal.state);
    // Find actual segments of the same state overlapping `[idealIn - pad, idealOut + pad]`
    // (or strictly overlapping for passive `palm` segments so adjacent gestures don't bleed in)
    const pad = isActiveEvent ? toleranceSec : 0.02;
    const candidates = actualSegs.filter(
      (a) =>
        a.state === ideal.state &&
        (overlapSec(ideal.idealInSec, ideal.idealOutSec, a.actualInSec, a.actualOutSec) > 0 ||
          (isActiveEvent &&
            a.actualOutSec >= ideal.idealInSec - pad &&
            a.actualInSec <= ideal.idealOutSec + pad &&
            Math.min(Math.abs(a.actualInSec - ideal.idealInSec), Math.abs(a.actualOutSec - ideal.idealOutSec)) <= pad)),
    );

    if (candidates.length === 0) {
      rows.push({
        segId: ideal.id,
        segIndex: ideal.segIndex,
        state: ideal.state,
        isActiveEvent,
        idealInSec: ideal.idealInSec,
        idealOutSec: ideal.idealOutSec,
        durationMs: ideal.durationMs,
        actualInSec: null,
        actualOutSec: null,
        inDeltaMs: null,
        outDeltaMs: null,
        iouOverlap: 0,
        flickerCount: 0,
        verdict: "MISSED",
      });
      continue;
    }

    // Prefer candidates with genuine positive overlap when any exist
    const strictOverlaps = candidates.filter(
      (a) => overlapSec(ideal.idealInSec, ideal.idealOutSec, a.actualInSec, a.actualOutSec) > 0,
    );
    const chosen = strictOverlaps.length > 0 ? strictOverlaps : [candidates[0]];
    for (const c of chosen) matchedActualIds.add(c.index);

    const first = chosen[0];
    const last = chosen[chosen.length - 1];
    const inter = chosen.reduce(
      (acc, c) => acc + overlapSec(ideal.idealInSec, ideal.idealOutSec, c.actualInSec, c.actualOutSec),
      0,
    );
    const actualSpan = chosen.reduce((acc, c) => acc + Math.max(0, c.actualOutSec - c.actualInSec), 0);
    const idealSpan = Math.max(0.001, ideal.idealOutSec - ideal.idealInSec);
    const union = Math.max(0.001, idealSpan + actualSpan - inter);
    const iou = Number((inter / union).toFixed(3));

    const inDeltaMs = Math.round((first.actualInSec - ideal.idealInSec) * 1000);
    const outDeltaMs = Math.round((last.actualOutSec - ideal.idealOutSec) * 1000);
    const flickerCount = Math.max(0, chosen.length - 1);

    let verdict = "MATCH";
    if (iou < 0.2) verdict = "MISSED";
    else if (flickerCount > 0) verdict = "FLICKER";
    else if (iou < 0.65) verdict = "PARTIAL";
    else if (Math.abs(inDeltaMs) > timingPassMs || Math.abs(outDeltaMs) > timingPassMs) verdict = "TIMING_LAG";

    rows.push({
      segId: ideal.id,
      segIndex: ideal.segIndex,
      state: ideal.state,
      isActiveEvent,
      idealInSec: ideal.idealInSec,
      idealOutSec: ideal.idealOutSec,
      durationMs: ideal.durationMs,
      actualInSec: first.actualInSec,
      actualOutSec: last.actualOutSec,
      inDeltaMs,
      outDeltaMs,
      iouOverlap: iou,
      flickerCount,
      verdict,
    });
  }

  // Spurious extra active gesture segments (e.g. false pans/zooms outside any matched Ideal event)
  const spuriousSegments = actualSegs
    .filter((a) => ACTIVE_GESTURE_STATES.has(a.state) && !matchedActualIds.has(a.index))
    .map((a) => ({
      state: a.state,
      actualInSec: a.actualInSec,
      actualOutSec: a.actualOutSec,
      durationMs: a.durationMs,
      labels: a.labels,
    }));

  const activeRows = rows.filter((r) => r.isActiveEvent);
  const matchedActive = activeRows.filter((r) => r.verdict !== "MISSED");
  const cleanActive = activeRows.filter((r) => r.verdict === "MATCH" || r.verdict === "TIMING_LAG");
  const inDeltas = matchedActive.map((r) => r.inDeltaMs).filter((v) => typeof v === "number");
  const outDeltas = matchedActive.map((r) => r.outDeltaMs).filter((v) => typeof v === "number");
  const absInDeltas = inDeltas.map((v) => Math.abs(v));
  const absOutDeltas = outDeltas.map((v) => Math.abs(v));

  const meanIoU =
    activeRows.length > 0
      ? Number((activeRows.reduce((s, r) => s + r.iouOverlap, 0) / activeRows.length).toFixed(3))
      : 1;
  const eventMatchRate =
    activeRows.length > 0
      ? Number(((matchedActive.length / activeRows.length) * 100).toFixed(2))
      : 100;
  const cleanEventRate =
    activeRows.length > 0
      ? Number(((cleanActive.length / activeRows.length) * 100).toFixed(2))
      : 100;
  const totalFlickers = activeRows.reduce((s, r) => s + r.flickerCount, 0);

  return {
    durationSec: idealSpec.durationSec,
    fps: idealSpec.fps,
    summary: {
      totalIdealSegments: rows.length,
      totalActiveIdealEvents: activeRows.length,
      matchedActiveEvents: matchedActive.length,
      missedActiveEvents: activeRows.length - matchedActive.length,
      eventMatchRate,
      cleanEventRate,
      meanActiveIoU: meanIoU,
      medianInDeltaMs: percentile(inDeltas, 50),
      p90AbsInDeltaMs: percentile(absInDeltas, 90),
      medianOutDeltaMs: percentile(outDeltas, 50),
      p90AbsOutDeltaMs: percentile(absOutDeltas, 90),
      totalFlickers,
      spuriousActiveEvents: spuriousSegments.length,
      selectEventsCount: (actualTimeline.selectEvents || []).length,
      deselectEventsCount: (actualTimeline.deselectEvents || []).length,
    },
    rows,
    spuriousSegments,
    selectEvents: actualTimeline.selectEvents || [],
    deselectEvents: actualTimeline.deselectEvents || [],
  };
}

/**
 * Computes a single 0..100 composite quality score for ranking candidate models/configs
 * across both offline and real-Chrome runs (penalizing 0H dropouts, flickers, and false clicks!).
 */
/**
 * Headline grade for a composite score against gold (A ≥ 90 · B ≥ 80 · C ≥ 70 · D ≥ 60 · F below).
 * Display only: promotion verdicts come from goal-evaluator, never from the grade.
 */
export function gradeOf(composite) {
  if (composite === null || composite === undefined || composite === "") return null;
  const n = Number(composite);
  if (!Number.isFinite(n)) return null;
  return n >= 90 ? "A" : n >= 80 ? "B" : n >= 70 ? "C" : n >= 60 ? "D" : "F";
}

export function computeCompositeQualityScore(metrics) {
  const f1 = Number(metrics.debouncedMacroF1 ?? 0); // 0..100
  const lagF1 = Number(metrics.lagAlignedMacroF1 ?? f1);
  const eventMatch = Number(metrics.eventMatchRate ?? f1);
  const iouPct = Number(metrics.meanActiveIoU ?? 0) * 100;
  const zeroHandDropRate = Number(metrics.zeroHandDropRate ?? 0); // 0..100 (lower better)
  const reliability = Math.max(0, 100 - zeroHandDropRate * 2.5);
  const fps = Number(metrics.avgFps ?? 30);
  const fpsScore = Math.min(100, (fps / 28) * 100);

  const falseSelects = Number(metrics.unexpectedSelects ?? 0);
  const spuriousEvents = Number(metrics.spuriousActiveEvents ?? 0);
  const flickers = Number(metrics.totalFlickers ?? 0);
  const uiFlashes = Number(metrics.connectingZoomFlashes ?? 0) + Number(metrics.pinchApproachingFlashes ?? 0);

  const base =
    f1 * 0.34 +
    lagF1 * 0.16 +
    eventMatch * 0.18 +
    iouPct * 0.12 +
    reliability * 0.12 +
    fpsScore * 0.08;

  const penalty =
    Math.min(SCORING_WEIGHTS.maxFalseSelectPenalty, falseSelects * SCORING_WEIGHTS.falseSelectPenalty) +
    Math.min(SCORING_WEIGHTS.maxSpuriousEventPenalty, spuriousEvents * SCORING_WEIGHTS.spuriousEventPenalty) +
    Math.min(SCORING_WEIGHTS.maxFlickerPenalty, flickers * SCORING_WEIGHTS.flickerPenalty) +
    Math.min(SCORING_WEIGHTS.maxUiFlashPenalty, uiFlashes * SCORING_WEIGHTS.uiFlashPenalty);

  return Number(Math.max(0, Math.min(100, base - penalty)).toFixed(2));
}

/**
 * Aggregates scores for one model across N separate scenario clips (e.g. 5 distinct test videos),
 * exposing Cross-Scenario Mean AND Worst-Case Floor so configs never overfit to 1 clip.
 */
export function aggregateModelAcrossScenarios(modelId, scenarioResults) {
  if (!scenarioResults.length) {
    return {
      modelId,
      scenarioCount: 0,
      meanCompositeScore: 0,
      minCompositeScore: 0,
      meanDebouncedF1: 0,
      minDebouncedF1: 0,
      meanLagAlignedF1: 0,
      meanEventMatchRate: 0,
      meanActiveIoU: 0,
      meanZeroHandDropRate: 0,
      meanAvgFps: 0,
      medianInDeltaMs: null,
      medianOutDeltaMs: null,
      totalFlickers: 0,
      totalSpuriousEvents: 0,
      totalUnexpectedSelects: 0,
      scenarios: [],
    };
  }
  const n = scenarioResults.length;
  const avg = (fn) => Number((scenarioResults.reduce((s, r) => s + fn(r), 0) / n).toFixed(2));
  const minOf = (fn) => Number(Math.min(...scenarioResults.map(fn)).toFixed(2));
  const inDeltas = scenarioResults.map((r) => r.inOut?.summary?.medianInDeltaMs).filter((v) => typeof v === "number");
  const outDeltas = scenarioResults.map((r) => r.inOut?.summary?.medianOutDeltaMs).filter((v) => typeof v === "number");

  return {
    modelId,
    scenarioCount: n,
    meanCompositeScore: avg((r) => r.compositeScore),
    minCompositeScore: minOf((r) => r.compositeScore),
    meanDebouncedF1: avg((r) => r.debouncedMacroF1),
    minDebouncedF1: minOf((r) => r.debouncedMacroF1),
    meanLagAlignedF1: avg((r) => r.lagAlignedMacroF1 ?? r.debouncedMacroF1),
    meanEventMatchRate: avg((r) => r.inOut?.summary?.eventMatchRate ?? 0),
    meanActiveIoU: Number((scenarioResults.reduce((s, r) => s + (r.inOut?.summary?.meanActiveIoU ?? 0), 0) / n).toFixed(3)),
    meanZeroHandDropRate: avg((r) => r.zeroHandDropRate ?? 0),
    meanAvgFps: avg((r) => r.avgFps ?? 0),
    medianInDeltaMs: percentile(inDeltas, 50),
    medianOutDeltaMs: percentile(outDeltas, 50),
    totalFlickers: scenarioResults.reduce((s, r) => s + (r.inOut?.summary?.totalFlickers ?? 0), 0),
    totalSpuriousEvents: scenarioResults.reduce((s, r) => s + (r.inOut?.summary?.spuriousActiveEvents ?? 0), 0),
    totalUnexpectedSelects: scenarioResults.reduce((s, r) => s + (r.unexpectedSelects ?? 0), 0),
    scenarios: scenarioResults,
  };
}

/**
 * Formats a concise Markdown IN/OUT boundary diff table for reports.
 */
export function formatInOutMarkdownTable(inOut) {
  if (!inOut || !Array.isArray(inOut.rows)) return "";
  const s = inOut.summary;
  const lines = [
    "## Programmatic Ideal vs. Actual IN/OUT Boundary Audit",
    "",
    `- **Active Gesture Event Match**: **${s.matchedActiveEvents}/${s.totalActiveIdealEvents} (${s.eventMatchRate}%)** · **Mean IoU**: **${s.meanActiveIoU}** · **Mid-Event Flickers**: **${s.totalFlickers}**`,
    `- **IN Boundary Δ (Onset)**: median \`${s.medianInDeltaMs ?? "—"}ms\` (p90 |Δ| \`${s.p90AbsInDeltaMs ?? "—"}ms\`) · **OUT Boundary Δ (Release)**: median \`${s.medianOutDeltaMs ?? "—"}ms\` (p90 |Δ| \`${s.p90AbsOutDeltaMs ?? "—"}ms\`)`,
    `- **Spurious Extra Active Events**: **${s.spuriousActiveEvents}** · **Select Triggers**: **${s.selectEventsCount}** · **Deselect Triggers**: **${s.deselectEventsCount}**`,
    "",
    "| Seg | State | Ideal IN → OUT | Actual IN → OUT | IN Δ | OUT Δ | IoU | Flickers | Verdict |",
    "| :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | :--- |",
  ];
  for (const r of inOut.rows.filter((x) => x.isActiveEvent)) {
    const idealStr = `${r.idealInSec.toFixed(2)}s → ${r.idealOutSec.toFixed(2)}s`;
    const actStr = r.actualInSec !== null ? `${r.actualInSec.toFixed(2)}s → ${r.actualOutSec.toFixed(2)}s` : "*(missed)*";
    const inStr = r.inDeltaMs !== null ? `${r.inDeltaMs >= 0 ? "+" : ""}${r.inDeltaMs}ms` : "—";
    const outStr = r.outDeltaMs !== null ? `${r.outDeltaMs >= 0 ? "+" : ""}${r.outDeltaMs}ms` : "—";
    lines.push(
      `| \`${r.segId}\` | \`${r.state}\` | ${idealStr} | ${actStr} | ${inStr} | ${outStr} | ${r.iouOverlap.toFixed(2)} | ${r.flickerCount} | **${r.verdict}** |`,
    );
  }
  if (inOut.spuriousSegments.length > 0) {
    lines.push("", "### Spurious Extra Active Events (Not in Ideal Ground Truth)", "");
    for (const sp of inOut.spuriousSegments.slice(0, 12)) {
      lines.push(
        `- \`${sp.state}\` at \`${sp.actualInSec.toFixed(2)}s → ${sp.actualOutSec.toFixed(2)}s\` (${sp.durationMs}ms${sp.labels.length ? ` · ${sp.labels.join(", ")}` : ""})`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

function fmtTimecode(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(3).padStart(6, "0");
  return `${String(m).padStart(2, "0")}:${rem}`;
}

function angularDeltaDeg(az1, alt1, az2, alt2) {
  let dAz = ((az2 - az1 + 540) % 360) - 180;
  const meanAltRad = (((alt1 + alt2) * 0.5) * Math.PI) / 180;
  dAz *= Math.cos(meanAltRad);
  const dAlt = alt2 - alt1;
  return Math.hypot(dAz, dAlt);
}

/**
 * Report-only Subjective Feel Telemetry extracted from any trace (live Chrome or offline adapter replay).
 *
 * - `uniqueHandsHz`: genuine new hand update rate (distinct `uniqueHandsTick` or distinct coords/sec)
 * - `aimJitterNorm`: RMS frame-to-frame pointer delta during open-palm steady windows
 * - `releaseDriftDeg` & FOV-relative `releaseDriftFovFrac`: peak drift in 120ms after unpinch (report-only!)
 * - `zoomStaircaseMaxLog`: max single-frame |scaleDeltaLog| jump during 2H zoom holds
 */
export function computeFeelMetricsFromTrace(traceRows) {
  const firstWall = (Array.isArray(traceRows) ? traceRows : []).find(
    (r) => typeof r?.wallMs === "number" && Number.isFinite(r.wallMs),
  )?.wallMs ?? null;
  const rows = (Array.isArray(traceRows) ? traceRows : [])
    .map((r) => ({
      t: extractTraceTimeSec(r, firstWall),
      state: mapTraceRowToCanonicalState(r),
      uniqueHandsTick: typeof r.uniqueHandsTick === "number" ? r.uniqueHandsTick : null,
      pointer:
        r.pointerNorm && typeof r.pointerNorm.x === "number"
          ? { x: Number(r.pointerNorm.x), y: Number(r.pointerNorm.y) }
          : r.controls && typeof r.controls.pointerX === "number"
            ? { x: Number(r.controls.pointerX), y: Number(r.controls.pointerY) }
            : null,
      handsSig:
        Array.isArray(r.hands) && r.hands.length > 0
          ? r.hands.map((h) => `${h.cx ?? h.palmCenter?.x ?? ""},${h.cy ?? h.palmCenter?.y ?? ""},${h.pinchDistance ?? ""}`).join("|")
          : r.pointerNorm
            ? `${Number(r.pointerNorm.x).toFixed(4)},${Number(r.pointerNorm.y).toFixed(4)}`
            : null,
      camAzDeg: typeof r.camAzDeg === "number" && Number.isFinite(r.camAzDeg) ? r.camAzDeg : null,
      camAltDeg: typeof r.camAltDeg === "number" && Number.isFinite(r.camAltDeg) ? r.camAltDeg : null,
      fovDeg: typeof r.fovDeg === "number" && Number.isFinite(r.fovDeg) && r.fovDeg > 0 ? r.fovDeg : null,
      scaleDeltaLog: typeof r.scaleDeltaLog === "number" && Number.isFinite(r.scaleDeltaLog) ? r.scaleDeltaLog : null,
    }))
    .filter((r) => typeof r.t === "number")
    .sort((a, b) => a.t - b.t);

  if (rows.length < 2) {
    return {
      uniqueHandsHz: null,
      aimJitterNorm: null,
      releaseDriftDeg: null,
      releaseDriftFovFrac: null,
      zoomStaircaseMaxLog: null,
    };
  }

  const spanSec = Math.max(0.1, rows[rows.length - 1].t - rows[0].t);
  let uniqueHandUpdates = 0;
  let lastTick = null;
  let lastSig = null;
  for (const r of rows) {
    if (r.uniqueHandsTick !== null) {
      if (lastTick === null || r.uniqueHandsTick !== lastTick) {
        uniqueHandUpdates++;
        lastTick = r.uniqueHandsTick;
      }
    } else if (r.handsSig !== null) {
      if (r.handsSig !== lastSig) {
        uniqueHandUpdates++;
        lastSig = r.handsSig;
      }
    }
  }
  const uniqueHandsHz = uniqueHandUpdates > 0 ? Number((uniqueHandUpdates / spanSec).toFixed(2)) : null;

  // Aim jitter during calm open-palm frames (filter out large deliberate arm sweeps > 0.04/frame)
  const aimDeltasSq = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (a.state === "palm" && b.state === "palm" && a.pointer && b.pointer && b.t - a.t > 0.005 && b.t - a.t < 0.12) {
      const d = Math.hypot(b.pointer.x - a.pointer.x, b.pointer.y - a.pointer.y);
      if (d < 0.035) aimDeltasSq.push(d * d);
    }
  }
  const aimJitterNorm =
    aimDeltasSq.length >= 10
      ? Number(Math.sqrt(aimDeltasSq.reduce((s, v) => s + v, 0) / aimDeltasSq.length).toFixed(5))
      : null;

  // Peak release drift in 120ms immediately after exiting pinch / double_pinch, reported BOTH raw deg AND FOV-relative!
  const releaseDriftsDeg = [];
  const releaseDriftsFov = [];
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const cur = rows[i];
    const wasActive = prev.state === "pinch" || prev.state === "double_pinch";
    const isReleased = cur.state === "palm" || cur.state === "rest";
    if (!wasActive || !isReleased) continue;
    if (cur.camAzDeg === null || cur.camAltDeg === null) continue;
    const baseAz = cur.camAzDeg;
    const baseAlt = cur.camAltDeg;
    const baseFov = cur.fovDeg ?? 60;
    let maxDeg = 0;
    for (let j = i + 1; j < rows.length && rows[j].t - cur.t <= 0.125; j++) {
      if (rows[j].state === "pinch" || rows[j].state === "double_pinch") break;
      if (rows[j].camAzDeg === null || rows[j].camAltDeg === null) continue;
      const d = angularDeltaDeg(baseAz, baseAlt, rows[j].camAzDeg, rows[j].camAltDeg);
      if (d > maxDeg) maxDeg = d;
    }
    releaseDriftsDeg.push(maxDeg);
    releaseDriftsFov.push(maxDeg / Math.max(1, baseFov));
  }
  const releaseDriftDeg = releaseDriftsDeg.length
    ? Number(Math.max(...releaseDriftsDeg).toFixed(3))
    : null;
  const releaseDriftFovFrac = releaseDriftsFov.length
    ? Number(Math.max(...releaseDriftsFov).toFixed(4))
    : null;

  // Max single-frame zoom staircase jump during 2H zoom holds
  let maxZoomJump = null;
  for (const r of rows) {
    if (r.state === "double_pinch" && r.scaleDeltaLog !== null) {
      const mag = Math.abs(r.scaleDeltaLog);
      if (maxZoomJump === null || mag > maxZoomJump) maxZoomJump = mag;
    }
  }
  const zoomStaircaseMaxLog = maxZoomJump !== null ? Number(maxZoomJump.toFixed(4)) : null;

  return {
    uniqueHandsHz,
    aimJitterNorm,
    releaseDriftDeg,
    releaseDriftFovFrac,
    zoomStaircaseMaxLog,
  };
}

/**
 * Evaluates lightweight `labelMode: "event_windows"` clips (`events.json`) without
 * requiring 1,700-frame manual tagging.
 *
 * Matches:
 * - `select` windows -> `selectHits`, `selectExpected`, `selectMisses`, `phantomSelects`
 * - `dismiss` windows -> `dismissHits`, `dismissExpected`, `dismissMisses`, `phantomDismisses`
 * - `pinch` / `double_pinch` windows -> `activeEventHits`, `activeEventExpected`, `activeEventMisses`, `totalFlickers`
 * - `bystander_wave` / `bystander_present` windows -> `bystanderHijackFrames`
 * - `rest` windows -> `restFalseActiveFrames`
 */
export function evaluateEventWindowsFromTrace(traceRows, eventsDoc, opts = {}) {
  const padSec = opts.windowPadSec ?? 0.35;
  const actual = extractActualSegmentsFromTrace(traceRows, { fps: Number(eventsDoc?.fps || 30) });
  const windows = Array.isArray(eventsDoc?.windows) ? eventsDoc.windows : [];

  const selectWindows = windows.filter((w) => String(w.kind).toLowerCase() === "select").sort((a, b) => a.startSec - b.startSec);
  const dismissWindows = windows.filter((w) => String(w.kind).toLowerCase() === "dismiss").sort((a, b) => a.startSec - b.startSec);
  const dragWindows = windows.filter((w) => String(w.kind).toLowerCase() === "drag").sort((a, b) => a.startSec - b.startSec);
  const zoomWindows = windows.filter((w) => String(w.kind).toLowerCase() === "zoom").sort((a, b) => a.startSec - b.startSec);
  const aimWindows = windows.filter((w) => String(w.kind).toLowerCase() === "aim").sort((a, b) => a.startSec - b.startSec);
  const negSelectWindows = windows.filter((w) => String(w.kind).toLowerCase() === "negative_select");
  const negDismissWindows = windows.filter((w) => String(w.kind).toLowerCase() === "negative_dismiss");
  const gestureWindows = windows.filter((w) => ["pinch", "double_pinch"].includes(String(w.kind).toLowerCase()));
  const restWindows = windows.filter((w) => String(w.kind).toLowerCase() === "rest");
  const unclearWindows = windows.filter((w) => String(w.kind).toLowerCase() === "unclear");
  const bystanderWindows = windows.filter((w) =>
    ["bystander_wave", "bystander_present"].includes(String(w.kind).toLowerCase()),
  );
  const halfBounds =
    Array.isArray(eventsDoc?._halfBounds) &&
    typeof eventsDoc._halfBounds[0] === "number" &&
    typeof eventsDoc._halfBounds[1] === "number"
      ? eventsDoc._halfBounds
      : null;
  const inHalf = (t) => !halfBounds || (t >= halfBounds[0] - 1e-6 && t <= halfBounds[1] + 1e-6);
  const inUnclear = (t) => unclearWindows.some((w) => t >= w.startSec - 1e-6 && t <= w.endSec + 1e-6);

  // 1. Symmetric Select Matching (hits + misses + phantoms + selects that accidentally panned)
  const matchedSelectEventIdx = new Set();
  let selectHits = 0;
  let selectsThatPanned = 0;
  for (const w of selectWindows) {
    // Prefer an event inside [startSec - 0.05, endSec + padSec] over one deep in the pre-start pad.
    let idx = actual.selectEvents.findIndex(
      (ev, i) => !matchedSelectEventIdx.has(i) && ev.tSec >= w.startSec - 0.05 && ev.tSec <= w.endSec + padSec,
    );
    if (idx < 0) {
      idx = actual.selectEvents.findIndex(
        (ev, i) => !matchedSelectEventIdx.has(i) && ev.tSec >= w.startSec - padSec && ev.tSec <= w.endSec + padSec,
      );
    }
    if (idx >= 0) {
      matchedSelectEventIdx.add(idx);
      selectHits++;
    }
    if ((actual.panSegments || []).some((seg) => overlapSec(w.startSec, w.endSec, seg.actualInSec, seg.actualOutSec) > 0)) {
      selectsThatPanned++;
    }
  }
  const selectExpected = selectWindows.length;
  const selectMisses = Math.max(0, selectExpected - selectHits);
  const unmatchedSelectEvents = actual.selectEvents.filter((_, i) => !matchedSelectEventIdx.has(i));
  const phantomSelects = unmatchedSelectEvents.filter((ev) => inHalf(ev.tSec) && !inUnclear(ev.tSec)).length;

  // Selects that fired during or at the release of a labelled drag (never matched to a select window).
  const selectsDuringDrags = unmatchedSelectEvents.filter((ev) =>
    dragWindows.some((w) => ev.tSec >= w.startSec - 0.05 && ev.tSec <= w.endSec + padSec),
  ).length;

  // 2. Symmetric Dismiss Matching (hits + misses + phantoms)
  const matchedDismissEventIdx = new Set();
  let dismissHits = 0;
  for (const w of dismissWindows) {
    const idx = actual.deselectEvents.findIndex(
      (ev, i) => !matchedDismissEventIdx.has(i) && ev.tSec >= w.startSec - padSec && ev.tSec <= w.endSec + padSec,
    );
    if (idx >= 0) {
      matchedDismissEventIdx.add(idx);
      dismissHits++;
    }
  }
  const dismissExpected = dismissWindows.length;
  const dismissMisses = Math.max(0, dismissExpected - dismissHits);
  const phantomDismisses = actual.deselectEvents.filter((ev, i) => !matchedDismissEventIdx.has(i) && inHalf(ev.tSec) && !inUnclear(ev.tSec)).length;

  // 3. Active Gesture Window Matching:
  //    - drag: MUST enter real pan (`grab-pan`), NOT merely a held pinch (`pinch-tap`)
  //    - zoom: matches `double_pinch` (`two-hand-scale`)
  //    - legacy pinch / double_pinch: unchanged
  let activeHits = 0;
  let totalFlickers = 0;
  const rows = [];
  let dragHits = 0;
  const dragTakeHoldSamplesMs = [];
  for (let i = 0; i < dragWindows.length; i++) {
    const w = dragWindows[i];
    const hits = (actual.panSegments || []).filter(
      (a) => overlapSec(w.startSec, w.endSec, a.actualInSec, a.actualOutSec) > 0,
    );
    const matched = hits.length > 0;
    const heldOnly =
      !matched &&
      (actual.pinchHoldSegments || []).some((a) => overlapSec(w.startSec, w.endSec, a.actualInSec, a.actualOutSec) > 0);
    let takeHoldMs = null;
    if (matched) {
      dragHits++;
      activeHits++;
      totalFlickers += Math.max(0, hits.length - 1);
      takeHoldMs = Math.max(0, Math.round((hits[0].actualInSec - w.startSec) * 1000));
      dragTakeHoldSamplesMs.push(takeHoldMs);
    }
    rows.push({
      segId: w.id || `DRAG-${String(i + 1).padStart(2, "0")}`,
      state: "drag",
      isActiveEvent: true,
      idealInSec: Number(w.startSec),
      idealOutSec: Number(w.endSec),
      durationMs: Math.round((w.endSec - w.startSec) * 1000),
      actualInSec: matched ? hits[0].actualInSec : null,
      actualOutSec: matched ? hits[hits.length - 1].actualOutSec : null,
      inDeltaMs: matched ? takeHoldMs : null,
      outDeltaMs: matched ? Math.round((hits[hits.length - 1].actualOutSec - w.endSec) * 1000) : null,
      iouOverlap: matched ? 1 : 0,
      flickerCount: matched ? Math.max(0, hits.length - 1) : 0,
      verdict: !matched ? "MISSED" : hits.length > 1 ? "FLICKER" : "MATCH",
      note: heldOnly ? "held pinch only (never panned)" : undefined,
    });
  }
  const dragExpected = dragWindows.length;
  const dragMisses = Math.max(0, dragExpected - dragHits);
  const medianDragTakeHoldMs = percentile(dragTakeHoldSamplesMs, 50);

  let zoomHits = 0;
  for (let i = 0; i < zoomWindows.length; i++) {
    const w = zoomWindows[i];
    const hits = actual.segments.filter(
      (a) =>
        a.state === "double_pinch" &&
        overlapSec(w.startSec - padSec, w.endSec + padSec, a.actualInSec, a.actualOutSec) > 0,
    );
    const matched = hits.length > 0;
    if (matched) {
      zoomHits++;
      activeHits++;
      totalFlickers += Math.max(0, hits.length - 1);
    }
    rows.push({
      segId: w.id || `ZOOM-${String(i + 1).padStart(2, "0")}`,
      state: "zoom",
      isActiveEvent: true,
      idealInSec: Number(w.startSec),
      idealOutSec: Number(w.endSec),
      durationMs: Math.round((w.endSec - w.startSec) * 1000),
      actualInSec: matched ? hits[0].actualInSec : null,
      actualOutSec: matched ? hits[hits.length - 1].actualOutSec : null,
      inDeltaMs: matched ? Math.round((hits[0].actualInSec - w.startSec) * 1000) : null,
      outDeltaMs: matched ? Math.round((hits[hits.length - 1].actualOutSec - w.endSec) * 1000) : null,
      iouOverlap: matched ? 1 : 0,
      flickerCount: matched ? Math.max(0, hits.length - 1) : 0,
      verdict: !matched ? "MISSED" : hits.length > 1 ? "FLICKER" : "MATCH",
    });
  }
  const zoomExpected = zoomWindows.length;
  const zoomMisses = Math.max(0, zoomExpected - zoomHits);

  for (let i = 0; i < gestureWindows.length; i++) {
    const w = gestureWindows[i];
    const st = String(w.kind).toLowerCase();
    const hits = actual.segments.filter(
      (a) =>
        a.state === st &&
        overlapSec(w.startSec - padSec, w.endSec + padSec, a.actualInSec, a.actualOutSec) > 0,
    );
    const matched = hits.length > 0;
    if (matched) {
      activeHits++;
      totalFlickers += Math.max(0, hits.length - 1);
    }
    rows.push({
      segId: w.id || `WIN-${String(i + 1).padStart(2, "0")}`,
      state: st,
      isActiveEvent: true,
      idealInSec: Number(w.startSec),
      idealOutSec: Number(w.endSec),
      durationMs: Math.round((w.endSec - w.startSec) * 1000),
      actualInSec: matched ? hits[0].actualInSec : null,
      actualOutSec: matched ? hits[hits.length - 1].actualOutSec : null,
      inDeltaMs: matched ? Math.round((hits[0].actualInSec - w.startSec) * 1000) : null,
      outDeltaMs: matched ? Math.round((hits[hits.length - 1].actualOutSec - w.endSec) * 1000) : null,
      iouOverlap: matched ? 1 : 0,
      flickerCount: matched ? Math.max(0, hits.length - 1) : 0,
      verdict: !matched ? "MISSED" : hits.length > 1 ? "FLICKER" : "MATCH",
    });
  }

  // 3B. Unintended real pans starting during aim or rest (after 0.3 s release grace, excluding early drag takes)
  const PAN_GRACE_SEC = 0.3;
  let falsePans = 0;
  for (const w of [...aimWindows, ...restWindows]) {
    const nextDrag = dragWindows.find((d) => Math.abs(d.startSec - w.endSec) <= 0.05);
    for (const seg of actual.panSegments || []) {
      if (seg.actualInSec < w.startSec + PAN_GRACE_SEC || seg.actualInSec > w.endSec) continue;
      if (nextDrag && seg.actualInSec >= w.endSec - PAN_GRACE_SEC && seg.actualOutSec >= nextDrag.startSec) continue;
      falsePans++;
    }
  }

  // 3C. Cursor return latency after releasing a select or drag into an aim window
  const cursorReturnSamplesMs = [];
  const pinchReleaseWindows = [...selectWindows, ...dragWindows].sort((a, b) => a.startSec - b.startSec);
  const timedRows = actual.timedRows || [];
  for (const w of pinchReleaseWindows) {
    const nextAim = aimWindows.find(
      (a) => a.startSec >= w.endSec - 0.05 && a.startSec <= w.endSec + 0.1 && a.endSec > w.endSec + 0.05,
    );
    if (!nextAim) continue;
    const afterRows = timedRows.filter((r) => r.t >= w.endSec - 1e-6 && r.t <= nextAim.endSec + 1e-6);
    if (!afterRows.length) continue;
    const firstLive = afterRows.find((r) => r.liveAimCursor);
    const ms = firstLive
      ? Math.max(0, Math.round((firstLive.t - w.endSec) * 1000))
      : Math.round((nextAim.endSec - w.endSec) * 1000);
    cursorReturnSamplesMs.push(ms);
  }
  const medianCursorReturnMs = percentile(cursorReturnSamplesMs, 50);
  const p90CursorReturnMs = percentile(cursorReturnSamplesMs, 90);
  const cursorReturnCount = cursorReturnSamplesMs.length;

  // 4. Bystander & Rest inspection on raw trace rows
  const firstWall = (Array.isArray(traceRows) ? traceRows : []).find(
    (r) => typeof r?.wallMs === "number" && Number.isFinite(r.wallMs),
  )?.wallMs ?? null;
  let bystanderHijackFrames = 0;
  let restFalseActiveFrames = 0;
  let zeroHandDropFrames = 0;
  let expectedHandFrames = 0;

  for (const r of Array.isArray(traceRows) ? traceRows : []) {
    const t = extractTraceTimeSec(r, firstWall);
    if (t === null) continue;
    const st = mapTraceRowToCanonicalState(r);
    const inRest = restWindows.some((w) => t >= w.startSec && t <= w.endSec);
    if (inRest) {
      if (st !== "rest") restFalseActiveFrames++;
    } else if (gestureWindows.some((w) => t >= w.startSec && t <= w.endSec)) {
      expectedHandFrames++;
      if (st === "rest") zeroHandDropFrames++;
    }
    if (bystanderWindows.some((w) => t >= w.startSec && t <= w.endSec)) {
      if (r.bystanderHijack === true || r.bystanderGesturing === true) {
        bystanderHijackFrames++;
      } else if (
        bystanderWindows.some((w) => w.kind === "bystander_wave" && w.operatorHandsDown && t >= w.startSec && t <= w.endSec) &&
        st !== "rest"
      ) {
        bystanderHijackFrames++;
      }
    }
  }

  const zeroHandDropRate =
    expectedHandFrames > 0 ? Number(((zeroHandDropFrames / expectedHandFrames) * 100).toFixed(2)) : 0;
  const activeExpected = gestureWindows.length + dragExpected + zoomExpected;
  const activeMisses = Math.max(0, activeExpected - activeHits);

  return {
    scorerVersion: SCORER_VERSION,
    labelMode: "event_windows",
    actualTimeline: actual,
    pooledCounts: {
      selectExpected,
      selectHits,
      selectMisses,
      phantomSelects,
      selectsDuringDrags,
      selectsThatPanned,
      selectRecallPct: selectExpected > 0 ? Number(((selectHits / selectExpected) * 100).toFixed(2)) : null,
      selectPrecisionPct:
        selectHits + phantomSelects > 0
          ? Number(((selectHits / (selectHits + phantomSelects)) * 100).toFixed(2))
          : 100,
      dismissExpected,
      dismissHits,
      dismissMisses,
      phantomDismisses,
      dismissRecallPct: dismissExpected > 0 ? Number(((dismissHits / dismissExpected) * 100).toFixed(2)) : null,
      dismissPrecisionPct:
        dismissHits + phantomDismisses > 0
          ? Number(((dismissHits / (dismissHits + phantomDismisses)) * 100).toFixed(2))
          : 100,
      dragExpected,
      dragHits,
      dragMisses,
      medianDragTakeHoldMs,
      dragTakeHoldSamplesMs,
      zoomExpected,
      zoomHits,
      zoomMisses,
      falsePans,
      medianCursorReturnMs,
      p90CursorReturnMs,
      cursorReturnCount,
      cursorReturnSamplesMs,
      activeEventExpected: activeExpected,
      activeEventHits: activeHits,
      activeEventMisses: activeMisses,
      eventMatchRate: activeExpected > 0 ? Number(((activeHits / activeExpected) * 100).toFixed(2)) : 100,
      totalFlickers,
      bystanderHijackFrames,
      restFalseActiveFrames,
      zeroHandDropRate,
    },
    coverage: {
      positive_select: selectExpected > 0,
      negative_select:
        negSelectWindows.length > 0 ||
        restWindows.length > 0 ||
        gestureWindows.length > 0 ||
        dragExpected > 0 ||
        aimWindows.length > 0,
      positive_dismiss: dismissExpected > 0,
      negative_dismiss: negDismissWindows.length > 0 || restWindows.length > 0 || gestureWindows.length > 0,
      bystander: bystanderWindows.length > 0,
      rest: restWindows.length > 0,
      soft_palm: false,
      gestures: gestureWindows.length > 0 || dragExpected > 0 || zoomExpected > 0,
      non_gesture: restWindows.length > 0 || aimWindows.length > 0 || negSelectWindows.length > 0 || negDismissWindows.length > 0,
      drag: dragExpected > 0,
      zoom: zoomExpected > 0,
      aim: aimWindows.length > 0,
      cursor_return: cursorReturnCount > 0,
    },
    rows,
  };
}

/**
 * Pools numerator/denominator `k-of-N` counts across clips and repeat runs so goal checks
 * evaluate statistically meaningful pooled sample sizes (e.g. `<= 2 misses / 20 selects`).
 */
export function poolScenarioMetrics(scenarioEvals) {
  const list = Array.isArray(scenarioEvals) ? scenarioEvals : [];
  const sum = (fn) => list.reduce((acc, item) => acc + Number(fn(item) || 0), 0);
  const avgDefined = (vals) => {
    const clean = vals.filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!clean.length) return null;
    return Number((clean.reduce((a, b) => a + b, 0) / clean.length).toFixed(3));
  };

  const selectExpected = sum((e) => e.pooledCounts?.selectExpected);
  const selectHits = sum((e) => e.pooledCounts?.selectHits);
  const selectMisses = sum((e) => e.pooledCounts?.selectMisses);
  const phantomSelects = sum((e) => e.pooledCounts?.phantomSelects);
  const selectsDuringDrags = sum((e) => e.pooledCounts?.selectsDuringDrags);
  const selectsThatPanned = sum((e) => e.pooledCounts?.selectsThatPanned);

  const dismissExpected = sum((e) => e.pooledCounts?.dismissExpected);
  const dismissHits = sum((e) => e.pooledCounts?.dismissHits);
  const dismissMisses = sum((e) => e.pooledCounts?.dismissMisses);
  const phantomDismisses = sum((e) => e.pooledCounts?.phantomDismisses);

  const dragExpected = sum((e) => e.pooledCounts?.dragExpected);
  const dragHits = sum((e) => e.pooledCounts?.dragHits);
  const dragMisses = sum((e) => e.pooledCounts?.dragMisses);
  const allDragTakeHold = list.flatMap((e) =>
    Array.isArray(e.pooledCounts?.dragTakeHoldSamplesMs) ? e.pooledCounts.dragTakeHoldSamplesMs : [],
  );
  const medianDragTakeHoldMs = allDragTakeHold.length
    ? percentile(allDragTakeHold, 50)
    : avgDefined(list.map((e) => e.pooledCounts?.medianDragTakeHoldMs));

  const zoomExpected = sum((e) => e.pooledCounts?.zoomExpected);
  const zoomHits = sum((e) => e.pooledCounts?.zoomHits);
  const zoomMisses = sum((e) => e.pooledCounts?.zoomMisses);
  const falsePans = sum((e) => e.pooledCounts?.falsePans);

  const allCursorReturn = list.flatMap((e) =>
    Array.isArray(e.pooledCounts?.cursorReturnSamplesMs) ? e.pooledCounts.cursorReturnSamplesMs : [],
  );
  const cursorReturnCount = allCursorReturn.length || sum((e) => e.pooledCounts?.cursorReturnCount);
  const medianCursorReturnMs = allCursorReturn.length
    ? percentile(allCursorReturn, 50)
    : avgDefined(list.map((e) => e.pooledCounts?.medianCursorReturnMs));
  const p90CursorReturnMs = allCursorReturn.length
    ? percentile(allCursorReturn, 90)
    : avgDefined(list.map((e) => e.pooledCounts?.p90CursorReturnMs));

  const activeEventExpected = sum((e) => e.pooledCounts?.activeEventExpected);
  const activeEventHits = sum((e) => e.pooledCounts?.activeEventHits);
  const activeEventMisses = sum((e) => e.pooledCounts?.activeEventMisses);
  const totalFlickers = sum((e) => e.pooledCounts?.totalFlickers);
  const bystanderHijackFrames = sum((e) => e.pooledCounts?.bystanderHijackFrames);
  const restFalseActiveFrames = sum((e) => e.pooledCounts?.restFalseActiveFrames);

  const coverage = {
    positive_select: selectExpected > 0 || list.some((e) => e.coverage?.positive_select),
    negative_select: list.some((e) => e.coverage?.negative_select),
    positive_dismiss: dismissExpected > 0 || list.some((e) => e.coverage?.positive_dismiss),
    negative_dismiss: list.some((e) => e.coverage?.negative_dismiss),
    bystander: list.some((e) => e.coverage?.bystander),
    rest: list.some((e) => e.coverage?.rest),
    soft_palm: list.some((e) => e.coverage?.soft_palm),
    gestures: list.some((e) => e.coverage?.gestures),
    non_gesture: list.some((e) => e.coverage?.non_gesture),
    drag: dragExpected > 0 || list.some((e) => e.coverage?.drag),
    zoom: zoomExpected > 0 || list.some((e) => e.coverage?.zoom),
    aim: list.some((e) => e.coverage?.aim),
    cursor_return: cursorReturnCount > 0 || list.some((e) => e.coverage?.cursor_return),
  };

  return {
    scorerVersion: SCORER_VERSION,
    clipCount: list.length,
    selectExpected,
    selectHits,
    selectMisses,
    phantomSelects,
    selectsDuringDrags,
    selectsThatPanned,
    selectRecallPct: selectExpected > 0 ? Number(((selectHits / selectExpected) * 100).toFixed(2)) : null,
    dismissExpected,
    dismissHits,
    dismissMisses,
    phantomDismisses,
    dismissRecallPct: dismissExpected > 0 ? Number(((dismissHits / dismissExpected) * 100).toFixed(2)) : null,
    dragExpected,
    dragHits,
    dragMisses,
    medianDragTakeHoldMs,
    zoomExpected,
    zoomHits,
    zoomMisses,
    falsePans,
    medianCursorReturnMs,
    p90CursorReturnMs,
    cursorReturnCount,
    activeEventExpected,
    activeEventHits,
    activeEventMisses,
    eventMatchRate: activeEventExpected > 0 ? Number(((activeEventHits / activeEventExpected) * 100).toFixed(2)) : null,
    totalFlickers,
    bystanderHijackFrames,
    restFalseActiveFrames,
    zeroHandDropRate: avgDefined(list.map((e) => e.pooledCounts?.zeroHandDropRate ?? e.metrics?.zeroHandDropRate)),
    debouncedMacroF1: avgDefined(list.map((e) => e.metrics?.debouncedMacroF1)),
    lagAlignedMacroF1: avgDefined(list.map((e) => e.metrics?.lagAlignedMacroF1)),
    softPalmRejectionRate: avgDefined(list.map((e) => e.metrics?.nuance?.softPalmRejectionRate)),
    meanCompositeScore: avgDefined(list.map((e) => e.compositeScore)),
    minCompositeScore: (() => {
      const vals = list.map((e) => e.compositeScore).filter((v) => typeof v === "number" && Number.isFinite(v));
      return vals.length ? Number(Math.min(...vals).toFixed(2)) : null;
    })(),
    // Report-only telemetry (never a veto)
    feel: {
      uniqueHandsHz: avgDefined(list.map((e) => e.feel?.uniqueHandsHz)),
      aimJitterNorm: avgDefined(list.map((e) => e.feel?.aimJitterNorm)),
      releaseDriftDeg: avgDefined(list.map((e) => e.feel?.releaseDriftDeg)),
      releaseDriftFovFrac: avgDefined(list.map((e) => e.feel?.releaseDriftFovFrac)),
      zoomStaircaseMaxLog: avgDefined(list.map((e) => e.feel?.zoomStaircaseMaxLog)),
    },
    coverage,
  };
}

/**
 * Single Canonical Evaluation Entrypoint (`SCORER_VERSION = "2.0.0"`).
 * Produces the complete Vault `eval_doc` JSON used by CLI, Studio, and Python storage layer.
 */
export function evaluateDatasetTraceCanonical({
  traceRows,
  timelineJson = null,
  eventsJson = null,
  sourceLabel = "external-eval",
  modelsUsed = {},
  notes = "",
  runId = null,
  recipeSnapshot = null,
}) {
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const stamp = nowIso.replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  const rid = runId || `${stamp}_${String(sourceLabel || "eval").replace(/\s+/g, "_")}`;
  const rows = Array.isArray(traceRows) ? traceRows : [];
  const feel = computeFeelMetricsFromTrace(rows);

  const connectingFlashes = rows.filter(
    (r) => typeof r?.connectionLabel === "string" && r.connectionLabel.includes("Connecting Zoom"),
  ).length;
  const approachingFlashes = rows.filter(
    (r) => typeof r?.connectionLabel === "string" && r.connectionLabel.includes("Pinch Approaching"),
  ).length;

  // Mode B: Lightweight `events.json` clip
  if (!timelineJson && eventsJson) {
    const evRes = evaluateEventWindowsFromTrace(rows, eventsJson);
    const pc = evRes.pooledCounts;
    const compositeScore = computeCompositeQualityScore({
      debouncedMacroF1: pc.eventMatchRate,
      lagAlignedMacroF1: pc.eventMatchRate,
      eventMatchRate: pc.eventMatchRate,
      meanActiveIoU: pc.eventMatchRate / 100,
      zeroHandDropRate: pc.zeroHandDropRate,
      avgFps: 30,
      unexpectedSelects: pc.phantomSelects,
      spuriousActiveEvents: 0,
      totalFlickers: pc.totalFlickers,
      connectingZoomFlashes: connectingFlashes,
      pinchApproachingFlashes: approachingFlashes,
    });
    return {
      id: rid,
      scorerVersion: SCORER_VERSION,
      labelMode: "event_windows",
      createdAt: nowIso,
      source: sourceLabel,
      schemaId: String(eventsJson.schemaId || "event-windows-v1"),
      traceRowCount: rows.length,
      modelsUsed: modelsUsed || {},
      recipeSnapshot: recipeSnapshot || null,
      notes: notes || "",
      compositeScore,
      grade: gradeOf(compositeScore),
      metrics: {
        frameAccuracy: null,
        macroF1: null,
        debouncedFrameAccuracy: null,
        debouncedMacroF1: null,
        lagAlignedMacroF1: null,
        lagMs: 0,
        zeroHandDropRate: pc.zeroHandDropRate,
        avgFps: null,
        perState: {},
        perStateDebounced: {},
        latencies: {},
        nuance: {
          softPalmRejectionRate: null,
          nearContactRejectionRate: null,
          flatPadRecallRate: null,
          skewStabilityScore: null,
          connectingZoomFlashes: connectingFlashes,
          pinchApproachingFlashes: approachingFlashes,
        },
      },
      pooledCounts: pc,
      coverage: evRes.coverage,
      feel,
      inOut: { summary: pc, rows: evRes.rows, spuriousSegments: [] },
      actualSegments: evRes.actualTimeline.segments.map((s) => ({
        state: s.state,
        inSec: s.actualInSec,
        outSec: s.actualOutSec,
      })),
      disagreements: evRes.rows
        .filter((r) => r.verdict !== "MATCH")
        .map((r, idx) => ({
          id: `ERR-${String(idx + 1).padStart(2, "0")}`,
          kind: r.verdict.toLowerCase(),
          inFrame: 1,
          outFrame: 1,
          frameCount: 1,
          inSec: r.idealInSec,
          outSec: r.idealOutSec,
          inTimecode: fmtTimecode(r.idealInSec),
          outTimecode: fmtTimecode(r.idealOutSec),
          truthState: r.state,
          predictedState: r.verdict === "MISSED" ? "rest" : r.state,
          segmentId: r.segId,
        })),
    };
  }

  // Mode A: Frame-exact `timeline.json` clip
  const gt = timelineJson || { frames: [], segments: [] };
  const gtFrames = Array.isArray(gt.frames) ? gt.frames : [];
  const segByIdx = new Map((gt.segments || []).map((s) => [Number(s.index), s]));
  const schemaId = String(gt.schemaId || gt.gestureGrammar?.schemaId || "hand-4state-v1");
  const frameEval = evaluateFrameMetricsFromTrace(rows, gt);
  const idealSpec = extractIdealSegments(gt);
  const actualTimeline = extractActualSegmentsFromTrace(rows, { fps: idealSpec.fps || 30 });
  const inOut = matchIdealVsActualInOut(idealSpec, actualTimeline);

  // Build aligned per-frame predictions for Track 2 ribbon & clickable disagreements
  const firstWall = rows.find((r) => typeof r?.wallMs === "number" && Number.isFinite(r.wallMs))?.wallMs ?? null;
  const timed = rows
    .map((r) => ({ t: extractTraceTimeSec(r, firstWall), state: mapTraceRowToCanonicalState(r) }))
    .filter((r) => typeof r.t === "number")
    .sort((a, b) => a.t - b.t);
  const predStates = [];
  let ti = 0;
  for (let i = 0; i < gtFrames.length; i++) {
    if (!timed.length) {
      predStates.push("rest");
      continue;
    }
    const pts = Number(gtFrames[i][1]);
    while (ti + 1 < timed.length && timed[ti + 1].t <= pts) ti++;
    let best = timed[ti];
    if (ti + 1 < timed.length && Math.abs(timed[ti + 1].t - pts) + 0.004 < Math.abs(best.t - pts)) {
      best = timed[ti + 1];
    }
    predStates.push(best.state);
  }

  const rankMap = { rest: 0, empty: 0, palm: 1, primary_only: 1, pinch: 2, bystander_present: 2, double_pinch: 3 };
  const classifyKind = (tSt, pSt, seg) => {
    if (seg?.intentRole === "transition_skew") return "skew_edge";
    const tr = rankMap[tSt] ?? 1;
    const pr = rankMap[pSt] ?? 1;
    if (pr > tr) return "false_positive";
    if (pr < tr) return "false_negative";
    return "state_confusion";
  };

  const disagreements = [];
  for (let i = 0; i < gtFrames.length; ) {
    const seg = segByIdx.get(Number(gtFrames[i][2])) || { state: "palm", intentRole: "primary" };
    const tSt = seg.state;
    const pSt = predStates[i];
    if (tSt === pSt) {
      i++;
      continue;
    }
    const kind = classifyKind(tSt, pSt, seg);
    let j = i + 1;
    while (j < gtFrames.length) {
      const sj = segByIdx.get(Number(gtFrames[j][2])) || { state: "palm", intentRole: "primary" };
      if (sj.state !== tSt || predStates[j] !== pSt || classifyKind(sj.state, predStates[j], sj) !== kind) break;
      j++;
    }
    const inSec = Number(gtFrames[i][1]);
    const outSec = Number(gtFrames[j - 1][1]) + 1 / (idealSpec.fps || 30);
    disagreements.push({
      id: `ERR-${String(disagreements.length + 1).padStart(2, "0")}`,
      kind,
      inFrame: i + 1,
      outFrame: j,
      frameCount: j - i,
      inSec: Number(inSec.toFixed(4)),
      outSec: Number(outSec.toFixed(4)),
      inTimecode: fmtTimecode(inSec),
      outTimecode: fmtTimecode(outSec),
      truthState: tSt,
      predictedState: pSt,
      segmentId: seg.id || null,
    });
    i = j;
  }

  const actualSegments = [];
  if (gtFrames.length > 0) {
    let curP = predStates[0];
    let sF = 1;
    for (let k = 2; k <= gtFrames.length; k++) {
      if (predStates[k - 1] !== curP) {
        actualSegments.push({
          state: curP,
          inFrame: sF,
          outFrame: k - 1,
          frameCount: k - sF,
          inSec: Number(Number(gtFrames[sF - 1][1]).toFixed(4)),
          outSec: Number(Number(gtFrames[k - 1][1]).toFixed(4)),
        });
        curP = predStates[k - 1];
        sF = k;
      }
    }
    actualSegments.push({
      state: curP,
      inFrame: sF,
      outFrame: gtFrames.length,
      frameCount: gtFrames.length - sF + 1,
      inSec: Number(Number(gtFrames[sF - 1][1]).toFixed(4)),
      outSec: Number(idealSpec.durationSec.toFixed(4)),
    });
  }

  const selectCount = actualTimeline.selectEvents.length;
  const dismissCount = actualTimeline.deselectEvents.length;
  const debouncedF1 = frameEval.debounced?.macroF1 ?? 0;
  const lagF1 = frameEval.lagAligned?.macroF1 ?? debouncedF1;
  const zeroHandDropRate = frameEval.debounced?.zeroHandDropRate ?? 0;
  const compositeScore = computeCompositeQualityScore({
    debouncedMacroF1: debouncedF1,
    lagAlignedMacroF1: lagF1,
    eventMatchRate: inOut.summary.eventMatchRate,
    meanActiveIoU: inOut.summary.meanActiveIoU,
    zeroHandDropRate,
    avgFps: frameEval.avgFps || 30,
    unexpectedSelects: selectCount,
    spuriousActiveEvents: inOut.summary.spuriousActiveEvents,
    totalFlickers: inOut.summary.totalFlickers,
    connectingZoomFlashes: connectingFlashes,
    pinchApproachingFlashes: approachingFlashes,
  });

  const hasRestTruth = (gt.segments || []).some((s) => s.state === "rest");
  const hasGestureTruth = (gt.segments || []).some((s) => s.state === "pinch" || s.state === "double_pinch");
  const hasNonGestureTruth = (gt.segments || []).some((s) => s.state === "palm" || s.state === "rest");
  const pooledCounts = {
    selectExpected: 0,
    selectHits: 0,
    selectMisses: 0,
    phantomSelects: selectCount,
    dismissExpected: 0,
    dismissHits: 0,
    dismissMisses: 0,
    phantomDismisses: dismissCount,
    activeEventExpected: inOut.summary.totalActiveIdealEvents,
    activeEventHits: inOut.summary.matchedActiveEvents,
    activeEventMisses: inOut.summary.missedActiveEvents,
    eventMatchRate: inOut.summary.eventMatchRate,
    totalFlickers: inOut.summary.totalFlickers,
    bystanderHijackFrames: 0,
    restFalseActiveFrames: 0,
    zeroHandDropRate,
  };

  return {
    id: rid,
    scorerVersion: SCORER_VERSION,
    labelMode: "frame_exact",
    createdAt: nowIso,
    source: sourceLabel,
    schemaId,
    traceRowCount: rows.length,
    modelsUsed: modelsUsed || {},
    recipeSnapshot: recipeSnapshot || null,
    notes: notes || "",
    compositeScore,
    grade: gradeOf(compositeScore),
    metrics: {
      frameAccuracy: frameEval.strict?.frameAccuracy ?? 0,
      macroF1: frameEval.strict?.macroF1 ?? 0,
      debouncedFrameAccuracy: frameEval.debounced?.frameAccuracy ?? 0,
      debouncedMacroF1: debouncedF1,
      lagAlignedMacroF1: lagF1,
      lagMs: frameEval.lagAligned?.lagMs ?? 0,
      zeroHandDropRate,
      avgFps: frameEval.avgFps ?? 0,
      perState: frameEval.strict?.perState ?? {},
      perStateDebounced: frameEval.debounced?.perState ?? {},
      latencies: {
        onsetMedianMs: inOut.summary.medianInDeltaMs,
        onsetP90AbsMs: inOut.summary.p90AbsInDeltaMs,
        releaseMedianMs: inOut.summary.medianOutDeltaMs,
        releaseP90AbsMs: inOut.summary.p90AbsOutDeltaMs,
      },
      nuance: {
        softPalmRejectionRate: frameEval.softPalmRejectionRate,
        softPalmFrames: frameEval.nuanceCounts?.softPalmFrames ?? 0,
        nearContactRejectionRate: frameEval.nearContactRejectionRate,
        nearContactFrames: frameEval.nuanceCounts?.nearContactFrames ?? 0,
        flatPadRecallRate: frameEval.flatPadRecallRate,
        flatPadFrames: frameEval.nuanceCounts?.flatPadFrames ?? 0,
        skewStabilityScore: frameEval.skewStabilityScore,
        skewEdges: frameEval.nuanceCounts?.skewEdges ?? 0,
        connectingZoomFlashes: connectingFlashes,
        pinchApproachingFlashes: approachingFlashes,
      },
    },
    pooledCounts,
    coverage: {
      positive_select: false,
      negative_select: true,
      positive_dismiss: false,
      negative_dismiss: true,
      bystander: false,
      rest: hasRestTruth,
      soft_palm: (frameEval.nuanceCounts?.softPalmFrames ?? 0) > 0,
      gestures: hasGestureTruth,
      non_gesture: hasNonGestureTruth,
    },
    feel,
    inOut,
    actualSegments,
    disagreements,
  };
}
