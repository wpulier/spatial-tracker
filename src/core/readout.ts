/**
 * Readouts: an app's own per-frame verdict (and the numbers and limits behind it), for tuning.
 * docs/QA_STUDIES.md › "Readouts".
 *
 * Any app that judges frames ("is the hand still?", "is the palm facing the screen?", "is this a
 * click?") pushes one readout frame per evaluation:
 *
 *   const readout = createReadout({ id: "guided" });   // on with ?readout=guided (or ?readout=1)
 *   readout.push({
 *     state: "running/capture", verdict: "GREEN", reason: "ok", fix: null,
 *     subjects: [{ id: "L", reason: "ok", checks: [
 *       { id: "facing", value: 0.92, limit: { op: ">=", start: 0.72, hold: 0.6 } },
 *       { id: "shiftMm", value: 3.2, unit: "mm", limit: { op: "<=", start: 15, hold: 20 } },
 *     ] }],
 *   });
 *
 * The same frames then serve three ways, without the app doing anything else:
 *   1. Live console readout while you test: `[readout:guided] running/capture GREEN ok | L facing 0.92 ≥0.72 ✓ …`,
 *      at most twice a second and immediately when the verdict changes (filter the console by [readout).
 *   2. Every recording made with the tracker's recorder carries them: each live-trace row gets the latest
 *      `readout` frame per id, so the recording's as-recorded run has the app's verdicts, frame-aligned.
 *   3. Prepared footage: drive the app with a recorded clip instead of the camera (sim-live,
 *      `?simDataset=`); the same code pushes the same frames, collected from the trace (or from
 *      `globalThis.__spatialReadouts`).
 * scripts/score-clip.mjs --scorer readout then grades them against the clip's benchmark (approved gold, or a
 * hypothetical one: a draft or a hand-written expectation) and suggests limits from the numbers.
 *
 * Limits come in pairs: `start` (stricter, to begin) and `hold` (looser, once running), so a value
 * sitting at the edge doesn't flicker. Pass `holding: true` on a frame to judge against `hold`.
 */

export type ReadoutOp = ">=" | "<=" | ">" | "<";

export interface ReadoutLimit {
  op: ReadoutOp;
  /** The limit to start (stricter). */
  start: number;
  /** The limit while running (looser); defaults to start. */
  hold?: number;
}

export interface ReadoutCheck {
  id: string;
  value: number | null;
  unit?: string;
  limit?: ReadoutLimit;
  /** Computed from value and limit when left out. */
  ok?: boolean | null;
}

export interface ReadoutSubject {
  /** e.g. "L" / "R" for hands, a person id, ... */
  id: string;
  /** The one reason shown for this subject ("ok", "turned", "moving", ...). */
  reason?: string | null;
  checks: ReadoutCheck[];
}

export interface ReadoutFrame {
  id: string;
  /** Monotonic counter per readout (dedups frames attached to several trace rows). */
  seq?: number;
  /** performance.now() when pushed (the recorder aligns it with the trace). */
  atMs?: number;
  /** App phase, free-form ("lobby/setup", "running/capture", ...). */
  state?: string | null;
  /** Headline outcome ("GREEN" / "yellow", "click", "ok", ...). */
  verdict: string;
  /** The one reason behind it ("ok", "turned", "too-far", ...). */
  reason?: string | null;
  /** What the app is telling the person to fix, if anything. */
  fix?: string | null;
  /** Judge checks against their `hold` limits (already running). */
  holding?: boolean;
  subjects?: ReadoutSubject[];
  checks?: ReadoutCheck[];
  extra?: Record<string, unknown>;
}

export type ReadoutInput = Omit<ReadoutFrame, "id" | "seq" | "atMs">;

export interface Readout {
  readonly id: string;
  /** Printing to the console (pushing and recording always happen). */
  readonly printing: boolean;
  push(frame: ReadoutInput): ReadoutFrame;
  latest(): ReadoutFrame | null;
}

export interface ReadoutOptions {
  id: string;
  /** Print to the console. Default: on when the URL has ?readout=<id> (or ?readout=1 / all). */
  print?: boolean;
  /** Minimum gap between printed lines when nothing changed (default 500 ms). */
  printEveryMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/** Whether a check passes its limit (`holding` judges against the looser hold limit). Null without a value or limit. */
export function checkPasses(check: ReadoutCheck, holding = false): boolean | null {
  if (typeof check.ok === "boolean") return check.ok;
  if (check.value === null || check.value === undefined || !Number.isFinite(check.value) || !check.limit) return null;
  const lim = holding && typeof check.limit.hold === "number" ? check.limit.hold : check.limit.start;
  switch (check.limit.op) {
    case ">=":
      return check.value >= lim;
    case ">":
      return check.value > lim;
    case "<=":
      return check.value <= lim;
    case "<":
      return check.value < lim;
    default:
      return null;
  }
}

function fmtNum(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "?";
  const a = Math.abs(v);
  return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
}

function fmtChecks(checks: ReadoutCheck[], holding: boolean): string {
  return checks
    .map((c) => {
      const pass = checkPasses(c, holding);
      const lim = c.limit ? ` ${c.limit.op}${fmtNum(holding && typeof c.limit.hold === "number" ? c.limit.hold : c.limit.start)}` : "";
      return `${c.id} ${fmtNum(c.value)}${c.unit ?? ""}${lim}${pass === null ? "" : pass ? " ✓" : " ✗"}`;
    })
    .join(" ");
}

/** One console line: `[readout:<id>] <state> <verdict> <reason> fix=… | L … → reason | R … → reason`. */
export function formatReadoutLine(f: ReadoutFrame): string {
  const head = [`[readout:${f.id}]`, f.state, f.verdict, f.reason && f.reason !== f.verdict ? f.reason : null, `fix=${f.fix || "-"}`]
    .filter(Boolean)
    .join(" ");
  const parts: string[] = [];
  if (f.checks?.length) parts.push(fmtChecks(f.checks, Boolean(f.holding)));
  for (const s of f.subjects ?? []) parts.push(`${s.id} ${fmtChecks(s.checks, Boolean(f.holding))} → ${s.reason ?? "?"}`);
  return parts.length ? `${head} | ${parts.join(" | ")}` : `${head} | waiting…`;
}

// ── the readout bus: what recorders and sim-live drivers read ─────────────────────────────────────

interface ReadoutBus {
  latest: Map<string, ReadoutFrame>;
  /** Every frame since the last drain (capped), for sim-live drivers. */
  buffer: ReadoutFrame[];
  drain(): ReadoutFrame[];
}

const BUFFER_CAP = 50_000;

export function getReadoutBus(): ReadoutBus {
  const g = globalThis as unknown as { __spatialReadouts?: ReadoutBus };
  if (!g.__spatialReadouts) {
    const bus: ReadoutBus = {
      latest: new Map(),
      buffer: [],
      drain() {
        const out = bus.buffer;
        bus.buffer = [];
        return out;
      },
    };
    g.__spatialReadouts = bus;
  }
  return g.__spatialReadouts;
}

/** The newest frame of each readout pushed within `maxAgeMs` (what a trace row carries). */
export function freshReadouts(nowMs: number, maxAgeMs = 250): ReadoutFrame[] {
  const out: ReadoutFrame[] = [];
  for (const f of getReadoutBus().latest.values()) if (typeof f.atMs === "number" && nowMs - f.atMs <= maxAgeMs) out.push(f);
  return out;
}

function urlWants(id: string): boolean {
  try {
    const loc = (globalThis as unknown as { location?: { search?: string } }).location;
    const want = new URLSearchParams(loc?.search ?? "").getAll("readout").flatMap((v) => v.split(","));
    return want.some((w) => w === id || w === "1" || w === "all" || w === "true");
  } catch {
    return false;
  }
}

export function createReadout(opts: ReadoutOptions): Readout {
  const id = opts.id;
  const now = opts.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const log = opts.log ?? ((line: string) => console.log(line));
  const printing = opts.print ?? urlWants(id);
  const every = opts.printEveryMs ?? 500;
  let seq = 0;
  let lastPrintMs = -Infinity;
  let lastKey = "";
  let waitingPrinted = false;
  const bus = getReadoutBus();
  return {
    id,
    printing,
    push(input) {
      const frame: ReadoutFrame = { ...input, id, seq: ++seq, atMs: now() };
      bus.latest.set(id, frame);
      bus.buffer.push(frame);
      if (bus.buffer.length > BUFFER_CAP) bus.buffer.splice(0, bus.buffer.length - BUFFER_CAP);
      if (printing) {
        const empty = !(frame.subjects?.length || frame.checks?.length);
        if (empty) {
          if (!waitingPrinted) log(formatReadoutLine(frame));
          waitingPrinted = true;
        } else {
          waitingPrinted = false;
          const key = `${frame.state}|${frame.verdict}|${frame.reason}|${frame.fix}|${(frame.subjects ?? []).map((s) => s.reason).join(",")}`;
          if (key !== lastKey || frame.atMs! - lastPrintMs >= every) {
            log(formatReadoutLine(frame));
            lastPrintMs = frame.atMs!;
            lastKey = key;
          }
        }
      }
      return frame;
    },
    latest: () => bus.latest.get(id) ?? null,
  };
}
