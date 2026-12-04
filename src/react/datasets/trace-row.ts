/**
 * One live trace row per published frame (live_trace.jsonl). The fields the gesture engine decides are
 * built by `serializeControlsToTraceFields` alone, so an engine-tape replay rebuilds them with the very
 * same code and a row can be compared byte for byte with what was recorded live (docs/REPLAY_FIDELITY.md).
 */
import type { SpatialControlSignals, SpatialFrame } from "../../protocol";

/** The trace fields that come from the engine's output (everything else in a row comes from the frame). */
export function serializeControlsToTraceFields(controls: SpatialControlSignals | null | undefined): Record<string, unknown> {
  const activeChannel =
    controls?.diagnostics?.activeChannel ?? controls?.connection?.channel ?? null;
  const pinchActive = Boolean(
    controls?.grabActive ||
      controls?.gesture === "grab-pan" ||
      controls?.gesture === "pinch-tap" ||
      activeChannel === "pan",
  );
  const twoHandScaleActive = Boolean(
    controls?.gesture === "two-hand-scale" || activeChannel === "zoom",
  );
  return {
    gesture: controls?.gesture ?? "idle",
    activeChannel,
    selectSeq: controls?.primaryTapSeq ?? 0,
    deselectSeq: controls?.dismissSeq ?? 0,
    connectionLabel: controls?.connection?.label ?? null,
    connectionPhase: controls?.connection?.phase ?? null,
    blockReason: controls?.diagnostics?.blockReason ?? null,
    bimanualGraceActive: Boolean(controls?.diagnostics?.bimanualGraceActive),
    pointerNorm: controls?.pointer
      ? {
          x: Number(controls.pointer.x.toFixed(4)),
          y: Number(controls.pointer.y.toFixed(4)),
        }
      : null,
    scaleDeltaLog: Number((controls?.scaleDeltaLog ?? 0).toFixed(5)),
    controls: controls
      ? {
          gesture: controls.gesture,
          activeChannel,
          pinchActive,
          twoHandScaleActive,
          pointerX: Number((controls.pointer?.x ?? 0.5).toFixed(4)),
          pointerY: Number((controls.pointer?.y ?? 0.5).toFixed(4)),
          pinchStrength: Number((controls.pinchStrength ?? 0).toFixed(3)),
        }
      : null,
  };
}

export function serializeFrameToTraceRow(
  frame: SpatialFrame,
  tMs: number,
  flagged: boolean,
  uniqueHandsTick?: number,
): Record<string, unknown> {
  const hands = (frame.hands ?? []).map((h) => ({
    id: h.id,
    handedness: h.handedness,
    score: Number((h.score ?? 0).toFixed(3)),
    cx: Number((h.palmCenter?.x ?? 0.5).toFixed(4)),
    cy: Number((h.palmCenter?.y ?? 0.5).toFixed(4)),
    pinchDistance: Number((h.pinchDistance ?? 0).toFixed(4)),
    pinchRatio:
      h.pinchRatio != null
        ? Number(h.pinchRatio.toFixed(4))
        : h.scaleNorm > 0.005
          ? Number(((h.pinchDistance ?? 0) / h.scaleNorm).toFixed(4))
          : null,
    openness: Number((h.openness ?? 0).toFixed(3)),
    inRestZone: h.inEngagementZone === false,
  }));
  const c = serializeControlsToTraceFields(frame.controls);
  // Key order is part of the format: rows are compared as JSON text.
  return {
    seq: frame.frameSeq,
    tMs: Number(tMs.toFixed(1)),
    videoTimeSec: Number((tMs / 1000).toFixed(4)),
    fps: frame.source?.fps ?? 0,
    gesture: c.gesture,
    activeChannel: c.activeChannel,
    handsCount: hands.length,
    uniqueHandsTick: uniqueHandsTick ?? frame.frameSeq,
    subjectsCount: frame.subjects?.length ?? 0,
    primarySubjectId: frame.primarySubjectId ?? null,
    selectSeq: c.selectSeq,
    deselectSeq: c.deselectSeq,
    connectionLabel: c.connectionLabel,
    connectionPhase: c.connectionPhase,
    blockReason: c.blockReason,
    bimanualGraceActive: c.bimanualGraceActive,
    pointerNorm: c.pointerNorm,
    scaleDeltaLog: c.scaleDeltaLog,
    activeEngines: frame.activeEngines ?? {},
    hands,
    controls: c.controls,
    flagged,
  };
}
