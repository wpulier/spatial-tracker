/**
 * The judged part of a recording (docs/QA_STUDIES.md › Trimming the start and end). The person labelling marks
 * where the usable footage starts and ends (`usable` in events.json, locked with the labels): before it they
 * were reaching for Record or getting into place, after it reaching for Stop. Nothing is cut: the original
 * video, the trace and the engine tape stay whole, so replays stay exact. Every scorer judges only the rows
 * inside the range, through scoreJudged, so the hub and the experiment runner can't disagree.
 */
import { extractTraceTimeSec } from "./in-out-matcher.mjs";

/** [startSec, endSec] of the usable footage, or null when the whole recording is judged. */
export function usableRange(eventsJson) {
  const u = eventsJson?.usable;
  if (!u || typeof u.startSec !== "number" || typeof u.endSec !== "number" || !(u.endSec > u.startSec)) return null;
  return [u.startSec, u.endSec];
}

/** The trace rows inside the usable footage (all of them when there's no range). */
export function judgedRows(rows, eventsJson) {
  const r = usableRange(eventsJson);
  if (!r) return rows;
  return (rows || []).filter((row) => {
    const t = extractTraceTimeSec(row);
    return typeof t !== "number" || (t >= r[0] - 1e-6 && t <= r[1] + 1e-6);
  });
}

/** Score a trace with a study scorer on the usable footage only. Every scoring path goes through here. */
export function scoreJudged(scorer, args) {
  return scorer.score({ ...args, traceRows: judgedRows(args.traceRows, args.eventsJson) });
}
