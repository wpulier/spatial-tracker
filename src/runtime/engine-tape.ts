/**
 * Engine tape: an exact record of everything the gesture engine was given during a live session, so a
 * replay reproduces what the person saw, byte for byte, and a settings change replays "what would have
 * happened live" from the same hand data. docs/REPLAY_FIDELITY.md.
 *
 * What a tape holds (one JSON value per line):
 *   header  {k:"tape", format, v, meta, state}   the engine's full state when recording started
 *   update  {k:"u", i, t, a:{changed args}, d?:[removed arg keys], h}
 *           every update() call: its arguments exactly as passed (copied before the engine fills in hand
 *           fields), only the arguments whose value changed since the previous update, and a hash of the
 *           controls it returned
 *   event   {k:"reset"|"resetCategoryTransients"|"startNeutralCalibration", i, a:[args]}
 *           calls that change engine state outside update()
 *
 * Values are JSON with tags for what JSON can't hold (NaN, ±Infinity, -0, undefined, typed arrays, Map,
 * Set, class instances in the state snapshot), so nothing is rounded or dropped.
 */
import { DEFAULT_CALIBRATION, DEFAULT_UX_PROFILE, type CategoryId } from "../protocol";
import {
  SpatialGestureEngine,
  type GestureEngineTap,
  type GestureEngineTapCall,
  type GestureEngineUpdateParams,
} from "../processors/gesture-engine";
import type { SpatialControlSignals } from "../protocol";

export const ENGINE_TAPE_FORMAT = "spatial-engine-tape";
export const ENGINE_TAPE_VERSION = 1;

// ---------------------------------------------------------------------------------------------------
// Exact JSON
// ---------------------------------------------------------------------------------------------------

const TAG = "$tape";

type Tagged =
  | { [TAG]: "u" }
  | { [TAG]: "n"; v: "NaN" | "Infinity" | "-Infinity" | "-0" }
  | { [TAG]: "ta"; c: string; d: number[] }
  | { [TAG]: "map"; d: [unknown, unknown][] }
  | { [TAG]: "set"; d: unknown[] }
  | { [TAG]: "o"; c: string; f: Record<string, unknown> }
  | { [TAG]: "fn" };

function encodeNumber(v: number): number | Tagged {
  if (Number.isNaN(v)) return { [TAG]: "n", v: "NaN" };
  if (v === Infinity) return { [TAG]: "n", v: "Infinity" };
  if (v === -Infinity) return { [TAG]: "n", v: "-Infinity" };
  if (Object.is(v, -0)) return { [TAG]: "n", v: "-0" };
  return v;
}

/**
 * Plain-data copy of `value` that JSON.stringify keeps exactly. With `classes`, class instances are
 * kept with their constructor name (engine state); without, they're copied as plain objects (inputs).
 */
export function toTapeData(value: unknown, classes = false, seen = new Set<object>()): unknown {
  if (value === undefined) return { [TAG]: "u" };
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return encodeNumber(value);
  if (typeof value === "bigint") throw new Error("engine tape: bigint values aren't supported");
  if (typeof value === "function" || typeof value === "symbol") return { [TAG]: "fn" };
  const obj = value as object;
  if (seen.has(obj)) throw new Error("engine tape: circular reference");
  if (ArrayBuffer.isView(obj) && !(obj instanceof DataView)) {
    return { [TAG]: "ta", c: obj.constructor.name, d: Array.from(obj as unknown as ArrayLike<number>, (n) => encodeNumber(n) as number) };
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) return obj.map((v) => toTapeData(v, classes, seen));
    if (obj instanceof Map) return { [TAG]: "map", d: [...obj.entries()].map(([k, v]) => [toTapeData(k, classes, seen), toTapeData(v, classes, seen)]) };
    if (obj instanceof Set) return { [TAG]: "set", d: [...obj.values()].map((v) => toTapeData(v, classes, seen)) };
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj)) out[k] = toTapeData((obj as Record<string, unknown>)[k], classes, seen);
    const proto = Object.getPrototypeOf(obj);
    if (classes && proto && proto !== Object.prototype) return { [TAG]: "o", c: proto.constructor?.name ?? "?", f: out };
    return out;
  } finally {
    seen.delete(obj);
  }
}

const TYPED: Record<string, new (d: number[]) => unknown> = {
  Float32Array: Float32Array as never,
  Float64Array: Float64Array as never,
  Int8Array: Int8Array as never,
  Int16Array: Int16Array as never,
  Int32Array: Int32Array as never,
  Uint8Array: Uint8Array as never,
  Uint8ClampedArray: Uint8ClampedArray as never,
  Uint16Array: Uint16Array as never,
  Uint32Array: Uint32Array as never,
};

/** Inverse of toTapeData. `protos` resolves class names (engine state only). */
export function fromTapeData(data: unknown, protos?: Map<string, object>): unknown {
  if (data === null || typeof data !== "object") return data;
  if (Array.isArray(data)) return data.map((v) => fromTapeData(v, protos));
  const t = (data as Record<string, unknown>)[TAG];
  if (typeof t === "string") {
    const d = data as Tagged;
    switch (d[TAG]) {
      case "u":
        return undefined;
      case "n":
        return d.v === "NaN" ? NaN : d.v === "Infinity" ? Infinity : d.v === "-Infinity" ? -Infinity : -0;
      case "ta": {
        const C = TYPED[d.c];
        if (!C) throw new Error(`engine tape: unknown typed array ${d.c}`);
        return new C(d.d.map((n) => fromTapeData(n) as number));
      }
      case "map":
        return new Map(d.d.map(([k, v]) => [fromTapeData(k, protos), fromTapeData(v, protos)]));
      case "set":
        return new Set(d.d.map((v) => fromTapeData(v, protos)));
      case "fn":
        throw new Error("engine tape: a function was recorded where a value was expected");
      case "o": {
        const proto = protos?.get(d.c);
        if (!proto) throw new Error(`engine tape: no class ${d.c} to restore engine state into`);
        const inst = Object.create(proto) as Record<string, unknown>;
        for (const [k, v] of Object.entries(d.f)) inst[k] = fromTapeData(v, protos);
        return inst;
      }
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) out[k] = fromTapeData(v, protos);
  return out;
}

export const encodeTapeValue = (v: unknown): string => JSON.stringify(toTapeData(v));
export const decodeTapeValue = (s: string): unknown => fromTapeData(JSON.parse(s));

/** FNV-1a (32-bit) of a string, as 8 hex digits: enough to tell two outputs apart. */
export function tapeHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The hash a tape stores for an update's returned controls. */
export const controlsHash = (controls: SpatialControlSignals): string => tapeHash(encodeTapeValue(controls));

// ---------------------------------------------------------------------------------------------------
// Engine state snapshot
// ---------------------------------------------------------------------------------------------------

/** Engine fields that belong to the tape machinery, not to the engine's behaviour. */
const NOT_STATE = new Set(["taps", "tapDepth"]);

/** Every class used anywhere in a fresh engine's state, by constructor name. */
function engineClassProtos(): Map<string, object> {
  const protos = new Map<string, object>();
  const walk = (v: unknown, seen: Set<object>) => {
    if (!v || typeof v !== "object" || seen.has(v as object) || ArrayBuffer.isView(v)) return;
    seen.add(v as object);
    const proto = Object.getPrototypeOf(v);
    if (proto && proto !== Object.prototype && proto !== Array.prototype && !(v instanceof Map) && !(v instanceof Set)) {
      protos.set(proto.constructor.name, proto);
    }
    const vals = v instanceof Map ? [...v.values()] : v instanceof Set ? [...v] : Object.values(v as object);
    for (const x of vals) walk(x, seen);
  };
  walk(new SpatialGestureEngine(), new Set());
  return protos;
}

/** The engine's complete state as tape data (every own field, recursively). */
export function exportEngineState(engine: SpatialGestureEngine): unknown {
  const fields: Record<string, unknown> = {};
  for (const k of Object.keys(engine)) {
    if (NOT_STATE.has(k)) continue;
    fields[k] = toTapeData((engine as unknown as Record<string, unknown>)[k], true);
  }
  return fields;
}

function isClassData(d: unknown): d is { [TAG]: "o"; c: string; f: Record<string, unknown> } {
  return Boolean(d && typeof d === "object" && !Array.isArray(d) && (d as Record<string, unknown>)[TAG] === "o");
}

function isClassInstance(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof Map || v instanceof Set) return false;
  const proto = Object.getPrototypeOf(v);
  return Boolean(proto && proto !== Object.prototype);
}

/**
 * Restore recorded class-instance data into the instance a fresh engine already has at the same place.
 * Class names aren't relied on: production builds minify them (a browser tape says `ww` where Node's
 * bundle says `SelectablePointerFilter2D`), but every instance sits at the same field path in both.
 */
function restoreInto(existing: unknown, data: unknown, path: string, protos: Map<string, object>): unknown {
  if (!isClassData(data)) return fromTapeData(data, protos);
  if (isClassInstance(existing)) {
    for (const k of Object.keys(existing)) {
      if (!(k in data.f)) throw new Error(`engine tape: ${path}.${k} isn't in the recorded state (recorded with different engine code)`);
    }
    for (const [k, v] of Object.entries(data.f)) {
      if (!(k in existing)) throw new Error(`engine tape: ${path} has no field ${k} here (recorded with different engine code)`);
      existing[k] = restoreInto(existing[k], v, `${path}.${k}`, protos);
    }
    return existing;
  }
  const proto = protos.get(data.c);
  if (!proto) throw new Error(`engine tape: can't restore ${path}: a fresh engine has no object there to restore class ${data.c} into`);
  return fromTapeData(data, protos);
}

/** Make `engine` (normally a fresh one) hold exactly the exported state. */
export function importEngineState(engine: SpatialGestureEngine, state: unknown): void {
  const protos = engineClassProtos();
  const target = engine as unknown as Record<string, unknown>;
  const fields = state as Record<string, unknown>;
  for (const k of Object.keys(target)) {
    if (NOT_STATE.has(k)) continue;
    if (!(k in fields)) throw new Error(`engine tape: the recorded state has no field ${k} (recorded with different engine code)`);
  }
  for (const [k, v] of Object.entries(fields)) {
    if (!(k in target)) throw new Error(`engine tape: this engine has no field ${k} (recorded with different engine code)`);
    target[k] = restoreInto(target[k], v, k, protos);
  }
}

// ---------------------------------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------------------------------

export interface EngineTapeHeader {
  k: "tape";
  format: typeof ENGINE_TAPE_FORMAT;
  v: number;
  meta: Record<string, unknown>;
  state: unknown;
}

export interface EngineTapeUpdateLine {
  k: "u";
  i: number;
  /** timestampMs of the call (the engine's clock, = the frame's timestampMs). */
  t: number;
  /** Arguments whose value changed since the previous update, as tape data. */
  a: Record<string, unknown>;
  /** Argument keys present in the previous update and absent now. */
  d?: string[];
  /** controlsHash of what update() returned. */
  h: string;
}

export interface EngineTapeEventLine {
  k: Exclude<GestureEngineTapCall, "update">;
  i: number;
  a: unknown;
}

export type EngineTapeLine = EngineTapeHeader | EngineTapeUpdateLine | EngineTapeEventLine;

/**
 * Records one engine's calls as tape lines. `onLine` gets each line as it happens (the caller stores or
 * compresses them); nothing is buffered here.
 */
export class EngineTapeRecorder implements GestureEngineTap {
  private n = 0;
  private prevArgs = new Map<string, string>();
  private pending: { line: Omit<EngineTapeUpdateLine, "h">; } | null = null;
  private active = false;
  private lastUpdateT: number | null = null;
  private updates = 0;
  private detach: (() => void) | null = null;

  constructor(
    private readonly engine: SpatialGestureEngine,
    private readonly onLine: (line: string) => void,
  ) {}

  /** Writes the header (with the engine's current state) and starts recording. */
  start(meta: Record<string, unknown> = {}): void {
    if (this.active) return;
    const header: EngineTapeHeader = { k: "tape", format: ENGINE_TAPE_FORMAT, v: ENGINE_TAPE_VERSION, meta, state: exportEngineState(this.engine) };
    this.onLine(JSON.stringify(header));
    this.active = true;
    this.detach = this.engine.addTap(this);
  }

  stop(): void {
    if (!this.active) return;
    this.detach?.();
    this.detach = null;
    this.active = false;
    this.pending = null;
  }

  get isRecording(): boolean {
    return this.active;
  }

  /** Number of update() calls recorded. */
  get updateCount(): number {
    return this.updates;
  }

  /** timestampMs of the latest recorded update (joins a published frame to the update that made it). */
  get lastUpdateTimestampMs(): number | null {
    return this.lastUpdateT;
  }

  /** Index (line number, 0 = first call after the header) of the latest recorded update. */
  get lastUpdateIndex(): number | null {
    return this.updates ? this.lastIndex : null;
  }

  private lastIndex = -1;

  onCall(kind: GestureEngineTapCall, args: unknown): void {
    if (!this.active) return;
    const i = this.n++;
    if (kind !== "update") {
      this.onLine(JSON.stringify({ k: kind, i, a: toTapeData(args) } satisfies EngineTapeEventLine));
      return;
    }
    const params = args as GestureEngineUpdateParams;
    const a: Record<string, unknown> = {};
    const now = new Map<string, string>();
    for (const key of Object.keys(params)) {
      const enc = JSON.stringify(toTapeData((params as unknown as Record<string, unknown>)[key]));
      now.set(key, enc);
      if (this.prevArgs.get(key) !== enc) a[key] = JSON.parse(enc);
    }
    const removed = [...this.prevArgs.keys()].filter((k) => !now.has(k));
    this.prevArgs = now;
    this.pending = { line: { k: "u", i, t: params.timestampMs, a, ...(removed.length ? { d: removed } : {}) } };
  }

  onResult(controls: SpatialControlSignals): void {
    if (!this.active || !this.pending) return;
    const line: EngineTapeUpdateLine = { ...this.pending.line, h: controlsHash(controls) };
    this.pending = null;
    this.updates++;
    this.lastIndex = line.i;
    this.lastUpdateT = line.t;
    this.onLine(JSON.stringify(line));
  }
}

// ---------------------------------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------------------------------

export function parseEngineTape(text: string): EngineTapeLine[] {
  const lines = text.split("\n").filter((l) => l.trim());
  const out = lines.map((l) => JSON.parse(l) as EngineTapeLine);
  const head = out[0];
  if (!head || head.k !== "tape" || head.format !== ENGINE_TAPE_FORMAT) throw new Error("Not an engine tape (no header line)");
  if (head.v > ENGINE_TAPE_VERSION) throw new Error(`Engine tape v${head.v} is newer than this replay (v${ENGINE_TAPE_VERSION})`);
  return out;
}

export interface EngineTapeReplayTick {
  /** Tape index of the update. */
  i: number;
  t: number;
  controls: SpatialControlSignals;
  /** The hash recorded live, and whether this replay's output hashes the same. */
  recordedHash: string;
  same: boolean;
}

export interface EngineTapeReplayOptions {
  /** Change the arguments before each update (settings changes); a patched replay isn't compared. */
  patch?: (params: GestureEngineUpdateParams) => GestureEngineUpdateParams;
  onTick?: (tick: EngineTapeReplayTick, params: GestureEngineUpdateParams) => void;
}

export interface EngineTapeReplayResult {
  updates: number;
  events: number;
  /** Updates whose output differs from what was recorded live (always 0 for an exact replay). */
  mismatches: number;
  firstMismatch: number | null;
  patched: boolean;
}

/** Replay a tape through a fresh engine (state restored from the header). */
export function replayEngineTape(lines: EngineTapeLine[], opts: EngineTapeReplayOptions = {}): EngineTapeReplayResult {
  const [head, ...rest] = lines;
  if (!head || head.k !== "tape") throw new Error("Not an engine tape");
  const engine = new SpatialGestureEngine();
  importEngineState(engine, head.state);
  const args = new Map<string, unknown>();
  let updates = 0;
  let events = 0;
  let mismatches = 0;
  let firstMismatch: number | null = null;
  for (const line of rest) {
    if (line.k === "u") {
      for (const [key, v] of Object.entries(line.a)) args.set(key, v);
      for (const key of line.d ?? []) args.delete(key);
      // Fresh objects every call: the engine writes into the hands it's given.
      const params = Object.fromEntries([...args].map(([k, v]) => [k, fromTapeData(v)])) as unknown as GestureEngineUpdateParams;
      const used = opts.patch ? opts.patch(params) : params;
      const controls = engine.update(used);
      const same = controlsHash(controls) === line.h;
      if (!opts.patch && !same) {
        mismatches++;
        if (firstMismatch === null) firstMismatch = line.i;
      }
      updates++;
      opts.onTick?.({ i: line.i, t: line.t, controls, recordedHash: line.h, same }, used);
    } else if (line.k === "reset") {
      engine.reset();
      events++;
    } else if (line.k === "resetCategoryTransients") {
      engine.resetCategoryTransients((fromTapeData(line.a) as [CategoryId])[0]);
      events++;
    } else if (line.k === "startNeutralCalibration") {
      const [now, dur, lead] = fromTapeData(line.a) as [number, number, number];
      engine.startNeutralCalibration(now, dur, lead);
      events++;
    }
  }
  return { updates, events, mismatches, firstMismatch, patched: Boolean(opts.patch) };
}

// ---------------------------------------------------------------------------------------------------
// Settings changes (recipe paths → engine arguments), the same mapping the live app uses
// ---------------------------------------------------------------------------------------------------

export interface RecipeChange {
  path: string;
  value: unknown;
}

/**
 * Calibration settings the app reads before the engine: they change what the models see, how frames are
 * preprocessed, or which subject's hands reach the engine (frame-pipeline, subject-tracker, browser-router,
 * service-bridge, sources). A tape holds what came out of those steps, so it can't replay a change to them.
 */
export const UPSTREAM_CALIBRATION = new Set([
  "mirrorX",
  "modelParams",
  "darkRoomBoost",
  "operatorLockMode",
  "maxSubjects",
  "pinnedSubjectId",
  "openVocabPrompts",
  "edgeThreshold",
  "requestedSignals",
  "vlmPrompt",
  "groundingPrompt",
  "stageCalibration",
  "customYamnetClasses",
]);

/**
 * Settings the engine reads that also smooth body pose before the engine (the pipeline's and the subject
 * tracker's pose smoothers). Exact only on updates without a pose.
 */
export const POSE_SMOOTHING_CALIBRATION = new Set(["minCutoffHz", "betaSpeed", "kinematicFilter"]);

/** Recipe paths a tape can replay: settings only the engine reads. */
export function tapeReplayableChange(path: string): boolean {
  const cal = /^calibrationOverrides\.([^.]+)/.exec(path);
  if (cal) return !UPSTREAM_CALIBRATION.has(cal[1]);
  return (
    /^interactionConfig\./.test(path) ||
    /^actionBindings\.[A-Za-z]+\.(enabled|primitiveId)$/.test(path) ||
    /^actionShapers\./.test(path)
  );
}

function setPath(obj: Record<string, unknown>, parts: string[], value: unknown): void {
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    const next = cur[p];
    cur[p] = next && typeof next === "object" ? { ...(next as Record<string, unknown>) } : {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Apply recipe changes to one update's arguments, mirroring how the live app builds them
 * (resolveStackRuntime → calibration, stackToUxProfile → uxProfile in src/core/defaults-store.ts):
 * calibrationOverrides.X → calibration.X, actionShapers.X → calibration.actionShapers.X,
 * interactionConfig.X → uxProfile.X, actionBindings.A.enabled → uxProfile.enabledChannels.A,
 * actionBindings.A.primitiveId → uxProfile.bindings.A. Model changes can't replay from a tape.
 */
export function applyRecipeChanges(params: GestureEngineUpdateParams, changes: RecipeChange[]): GestureEngineUpdateParams {
  const out = { ...params } as GestureEngineUpdateParams & Record<string, unknown>;
  // Without these arguments the engine uses its defaults, so a change starts from those.
  const cal = { ...((out.calibration ?? DEFAULT_CALIBRATION) as unknown as Record<string, unknown>) };
  const ux = { ...((out.uxProfile ?? DEFAULT_UX_PROFILE) as unknown as Record<string, unknown>) };
  let calTouched = false;
  let uxTouched = false;
  for (const { path, value } of changes) {
    if (!tapeReplayableChange(path)) throw new Error(`${path} acts before the gesture engine; a tape can't replay it (needs sim-live)`);
    const parts = path.split(".");
    if (parts[0] === "calibrationOverrides" && POSE_SMOOTHING_CALIBRATION.has(parts[1]) && params.pose) {
      throw new Error(`${path} also smooths body pose before the gesture engine, and this recording has pose; a tape can't replay it exactly (needs sim-live)`);
    }
    if (parts[0] === "calibrationOverrides") {
      setPath(cal, parts.slice(1), value);
      calTouched = true;
    } else if (parts[0] === "actionShapers") {
      setPath(cal, ["actionShapers", ...parts.slice(1)], value);
      calTouched = true;
    } else if (parts[0] === "interactionConfig") {
      setPath(ux, parts.slice(1), value);
      uxTouched = true;
    } else if (parts[0] === "actionBindings") {
      setPath(ux, [parts[2] === "enabled" ? "enabledChannels" : "bindings", parts[1]], value);
      uxTouched = true;
    }
  }
  if (calTouched) out.calibration = cal as never;
  if (uxTouched) out.uxProfile = ux as never;
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Storage: gzip as lines arrive (a two-minute tape is tens of MB as text, a few MB compressed)
// ---------------------------------------------------------------------------------------------------

export interface TapeLineSink {
  write(line: string): void;
  /** The whole tape as `engine_tape.jsonl.gz` (or plain `.jsonl` where gzip isn't available). */
  finish(): Promise<{ blob: Blob; gzip: boolean; lines: number }>;
}

export function createTapeLineSink(): TapeLineSink {
  let lines = 0;
  if (typeof CompressionStream === "undefined") {
    const parts: string[] = [];
    return {
      write(line) {
        parts.push(line + "\n");
        lines++;
      },
      async finish() {
        return { blob: new Blob(parts, { type: "application/x-ndjson" }), gzip: false, lines };
      },
    };
  }
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const enc = new TextEncoder();
  const chunks: BlobPart[] = [];
  const drained = (async () => {
    const reader = cs.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
  })();
  return {
    write(line) {
      void writer.write(enc.encode(line + "\n"));
      lines++;
    },
    async finish() {
      await writer.close();
      await drained;
      return { blob: new Blob(chunks, { type: "application/gzip" }), gzip: true, lines };
    },
  };
}
