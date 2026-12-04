/**
 * Engine-tape replay in Node (docs/REPLAY_FIDELITY.md): prove a run's tape reproduces its trace exactly,
 * and replay the same tape with settings changes as "what the app would have done live".
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { loadTapeSdk } from "./load-sdk.mjs";

export function readTapeText(file) {
  const buf = fs.readFileSync(file);
  return (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf).toString("utf8");
}

export function readTraceRows(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

/** A run's tape and trace files (run.json paths are relative to the run folder). */
export function runFiles(clipDir, runId) {
  const runDir = path.join(clipDir, "runs", runId);
  const run = JSON.parse(fs.readFileSync(path.join(runDir, "run.json"), "utf8"));
  const inside = (rel) => {
    if (!rel) return null;
    const p = path.resolve(runDir, rel);
    if (!p.startsWith(path.resolve(clipDir) + path.sep)) throw new Error(`Run ${runId} points outside its clip: ${rel}`);
    return fs.existsSync(p) ? p : null;
  };
  return { run, runDir, trace: inside(run.trace || "trace.jsonl"), tape: inside(run.tape) };
}

/**
 * Replay `tapeText` (optionally with recipe `changes`) and rebuild every trace row that an engine update
 * produced: the recorded row with the engine-decided fields replaced by the replay's, through the same
 * serializer the recorder uses. Rows no update produced (engineTick null) are kept as recorded.
 */
export async function replayTapeTrace({ tapeText, rows, changes = null, root }) {
  // A row no engine update made (the hub computed its gestures, backend-stream) would keep its recorded
  // controls under any settings, so a settings replay of that recording can't be exact.
  const untappedRows = rows.filter((r) => r.engineTick === undefined || r.engineTick === null).length;
  if (changes?.length && untappedRows) {
    throw new Error(
      `${untappedRows} of ${rows.length} rows of this recording weren't made by the browser's gesture engine (the hub computed them), so a settings replay can't be exact. Sim-live it instead.`,
    );
  }
  const sdk = await loadTapeSdk(root);
  const lines = sdk.parseEngineTape(tapeText);
  const fieldsAt = new Map();
  const hashes = [];
  const patch = changes?.length ? (p) => sdk.applyRecipeChanges(p, changes) : undefined;
  const res = sdk.replayEngineTape(lines, {
    patch,
    onTick: (t) => {
      fieldsAt.set(t.i, sdk.serializeControlsToTraceFields(t.controls));
      hashes.push({ i: t.i, recorded: t.recordedHash, now: sdk.controlsHash(t.controls) });
    },
  });
  let missing = 0;
  let untapped = 0;
  const out = rows.map((row) => {
    if (row.engineTick === undefined || row.engineTick === null) {
      untapped++;
      return row;
    }
    const f = fieldsAt.get(row.engineTick);
    if (!f) {
      missing++;
      return row;
    }
    return { ...row, ...f };
  });
  const changedUpdates = hashes.filter((h) => h.recorded !== h.now).length;
  return { header: lines[0], result: res, rows: out, missing, untapped, changedUpdates, updates: hashes.length, outputHashes: hashes.map((h) => h.now) };
}

/**
 * What the engine decided on each update in a stretch of the recording, replayed exactly (or with `changes`):
 * the measuring step before naming a cause (docs/QA_STUDIES.md › Rules). Each record is one engine update with
 * the video time of the row it made, the pause since the previous update, and the engine's own diagnostics.
 */
export async function probeTape({ tapeText, rows, changes = null, root, fromSec = -Infinity, toSec = Infinity }) {
  const sdk = await loadTapeSdk(root);
  const lines = sdk.parseEngineTape(tapeText);
  const timeAt = new Map();
  for (const r of rows) if (r.engineTick !== undefined && r.engineTick !== null && typeof r.videoTimeSec === "number") timeAt.set(r.engineTick, r.videoTimeSec);
  const out = [];
  const patch = changes?.length ? (p) => sdk.applyRecipeChanges(p, changes) : undefined;
  let prevT = null;
  const res = sdk.replayEngineTape(lines, {
    patch,
    onTick: (t, args) => {
      const sec = timeAt.get(t.i);
      if (sec === undefined) return;
      const gapMs = prevT === null ? null : Math.round((sec - prevT) * 1000);
      prevT = sec;
      if (sec < fromSec || sec > toSec) return;
      const d = t.controls.diagnostics || {};
      const a = d.primaryHandAnatomy || null;
      out.push({
        tick: t.i,
        t: sec,
        gapMs,
        hands: (args?.hands || []).map((h) => h.handedness || "?").join("+") || "-",
        gesture: t.controls.gesture ?? null,
        fsm: d.fsmState ?? null,
        rawPose: d.rawPose ?? null,
        channel: d.activeChannel ?? null,
        block: d.blockReason ?? null,
        pinchRatio: typeof a?.pinchRatio === "number" ? Number(a.pinchRatio.toFixed(3)) : null,
        palmFacing: typeof a?.palmFacing === "number" ? Number(a.palmFacing.toFixed(2)) : null,
        same: t.same,
      });
    },
  });
  return { updates: res.updates, mismatches: res.mismatches, records: out };
}

/** Byte-for-byte check: does the tape reproduce the recorded trace? */
export async function checkParity({ tapeText, rows, root }) {
  const r = await replayTapeTrace({ tapeText, rows, root });
  let same = 0;
  let firstDiff = null;
  let withTick = 0;
  for (let k = 0; k < rows.length; k++) {
    if (rows[k].engineTick === undefined || rows[k].engineTick === null) continue;
    withTick++;
    const a = JSON.stringify(rows[k]);
    const b = JSON.stringify(r.rows[k]);
    if (a === b) same++;
    else if (!firstDiff) {
      const field = Object.keys(rows[k]).find((key) => JSON.stringify(rows[k][key]) !== JSON.stringify(r.rows[k][key]));
      firstDiff = { row: k, seq: rows[k].seq, videoTimeSec: rows[k].videoTimeSec, field, live: rows[k][field], replay: r.rows[k][field] };
    }
  }
  const exact = r.result.mismatches === 0 && r.missing === 0 && withTick > 0 && same === withTick;
  return {
    status: exact ? "exact" : withTick === 0 ? "no-engine-rows" : "diverged",
    updates: r.result.updates,
    events: r.result.events,
    outputMismatches: r.result.mismatches,
    firstOutputMismatch: r.result.firstMismatch,
    rows: rows.length,
    rowsFromEngine: withTick,
    rowsIdentical: same,
    rowsWithoutEngine: r.untapped,
    rowsMissingFromTape: r.missing,
    firstDiff,
    tapeMeta: r.header?.meta ?? null,
  };
}

/**
 * Store a replayed trace on a clip as a "tape-replay" run (fidelity exact) through the hub, which grades it
 * like any run. `spec.config.recipe` should be the full settings the replay stands for: promotion reads it.
 */
export async function postTapeRun(hub, clipId, spec, rows) {
  const text = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  const form = new FormData();
  form.append("run", new Blob([JSON.stringify({ kind: "tape-replay", fidelity: "exact", approach: "engine-tape replay", ...spec })], { type: "application/json" }), "run.json");
  form.append("trace", new Blob([text], { type: "application/x-ndjson" }), "trace.jsonl");
  const res = await fetch(`${hub}/api/datasets/${encodeURIComponent(clipId)}/runs`, { method: "POST", body: form }).then((x) => x.json());
  if (!res?.ok) throw new Error(res?.error || "the hub refused the run");
  return res;
}
