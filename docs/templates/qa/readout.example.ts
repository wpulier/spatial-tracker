/**
 * Template: expose an app's own per-frame verdict as a readout (docs/QA_STUDIES.md §10).
 *
 * Wrap the place the app already decides "ok or not, and why" (e.g. a guided session's pose checks).
 * One push per evaluation gives you the live console readout (?readout=<id>), the same data inside
 * every recording's trace, and, with the readout scorer, grades and suggested limits against gold
 * or a hypothetical benchmark.
 */
import { createReadout } from "@spatial-tracker/sdk/capture";

// Keep an existing debug flag if the app has one: createReadout({ id: "guided", print: params.has("guidedDebug") })
const readout = createReadout({ id: "guided" });

interface HandCheck {
  side: "L" | "R";
  distanceCm: number;
  facing: number;
  shiftMm: number;
  reason: string; // "ok" | "turned" | "moving" | "too-far" | ...
}

/** Call wherever the app computes its verdict, once per frame it judges. */
export function reportFrame(phase: string, green: boolean, fix: string | null, hands: HandCheck[], recording: boolean) {
  readout.push({
    state: phase,
    verdict: green ? "GREEN" : "yellow",
    reason: hands.find((h) => h.reason !== "ok")?.reason ?? (hands.length ? "ok" : "no-hand"),
    fix,
    holding: recording, // judge against the looser hold limits once recording
    subjects: hands.map((h) => ({
      id: h.side,
      reason: h.reason,
      checks: [
        { id: "distanceCm", value: h.distanceCm, unit: "cm", limit: { op: "<=", start: 45, hold: 50 } },
        { id: "facing", value: h.facing, limit: { op: ">=", start: 0.72, hold: 0.6 } },
        { id: "shiftMm", value: h.shiftMm, unit: "mm", limit: { op: "<=", start: 15, hold: 20 } },
      ],
    })),
  });
}
