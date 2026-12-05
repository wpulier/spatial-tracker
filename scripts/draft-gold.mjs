#!/usr/bin/env node
/**
 * Draft a clip's benchmark (gold IN/OUT windows) from its ORIGINAL video, check the draft, and hand it to
 * a person to approve on the labelling page (where each suggested window flashes over the video).
 * docs/QA_STUDIES.md › "Drafting a benchmark".
 *
 *   node scripts/draft-gold.mjs brief  --clip <id>                         what the footage is for; stops if the goal is missing
 *   node scripts/draft-gold.mjs sheet  --clip <id> [--from 0] [--to 12] [--fps 2] [--cols 6] [--width 240] --out sheet.jpg
 *   node scripts/draft-gold.mjs save   --clip <id> --windows draft.json --by <agent name> [--usable 2.4,118.9]
 *        --usable: the judged part of the recording (lead-in and lead-out trimmed; nothing is cut). Windows must lie inside it.
 *   node scripts/draft-gold.mjs strips --clip <id> --out <dir> [--pad 0.5] [--fps 10] [--width 320]   IN/OUT frames per drafted window
 *   node scripts/draft-gold.mjs check  --clip <id> --window <n> (--ok | --unsure) [--note "..."] [--start s] [--end s] --by <agent>
 *
 * Rules the hub enforces or this tool keeps:
 * - Frames come from the original footage only (never the overlay, the trace or a score).
 * - Agents only draft: every window it saves is `confirmed: false` with `draftedBy`; a person confirms.
 * - A clip whose labels a person already locked is never overwritten from here.
 * Works from any repo: it talks to the hub (SPATIAL_TRACKER_URL, default http://127.0.0.1:8770).
 */
import fs from "node:fs";
import path from "node:path";

function parse(argv) {
  const o = { cmd: argv[0], hub: (process.env.SPATIAL_TRACKER_URL || "http://127.0.0.1:8770").replace(/\/+$/, "") };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--clip") o.clip = next();
    else if (a === "--out") o.out = next();
    else if (a === "--from") o.from = next();
    else if (a === "--to") o.to = next();
    else if (a === "--fps") o.fps = next();
    else if (a === "--cols") o.cols = next();
    else if (a === "--width") o.width = next();
    else if (a === "--pad") o.pad = next();
    else if (a === "--windows") o.windows = next();
    else if (a === "--window") o.window = Number(next());
    else if (a === "--by") o.by = next();
    else if (a === "--usable") o.usable = next();
    else if (a === "--note") o.note = next();
    else if (a === "--start") o.start = Number(next());
    else if (a === "--end") o.end = Number(next());
    else if (a === "--ok") o.verdict = true;
    else if (a === "--unsure") o.verdict = false;
    else if (a === "--tracker-url") o.hub = next().replace(/\/+$/, "");
    else throw new Error(`Unknown argument ${a}`);
  }
  if (!o.cmd || o.cmd === "--help" || o.cmd === "help") {
    console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 18).join("\n"));
    process.exit(0);
  }
  if (!o.clip) throw new Error("--clip <dataset id> is required");
  return o;
}

async function getJson(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status} from ${url}`);
  return body;
}

async function getJpeg(url, out) {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status} from ${url}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  return out;
}

const ds = (o, rest = "") => `${o.hub}/api/datasets/${encodeURIComponent(o.clip)}${rest}`;

async function currentEvents(o) {
  const detail = await getJson(ds(o));
  return { events: detail.events || null, detail };
}

function windowsInOrder(doc) {
  return (doc?.windows || []).filter((w) => w && typeof w.startSec === "number").sort((a, b) => a.startSec - b.startSec);
}

function refuseIfLocked(clip) {
  if (clip?.status?.labelsLocked) {
    throw new Error(`${clip.id}'s labels are locked by a person (gold). Drafts can't replace them; ask the person to reopen them on the labelling page.`);
  }
}

async function brief(o) {
  const { clip } = await getJson(ds(o, "/record"));
  const cap = clip.capture || {};
  const st = clip.study || {};
  const studyRef =
    st.projectId && st.surface && st.id
      ? `${st.projectId}/${st.surface}/${st.id}`
      : cap.projectId && cap.surface && cap.study
        ? `${cap.projectId}/${cap.surface}/${cap.study}`
        : null;
  let study = null;
  if (studyRef) {
    study = await getJson(`${o.hub}/api/studies/${studyRef}/record.json`).catch(() => null);
  }
  const ctx = clip.context || {};
  const doc = study?.study || {};
  const goalMissing = !doc.question || String(doc.question).startsWith("Not written yet");
  const lines = [
    `Clip ${clip.id} · ${clip.status.status} · labels: ${clip.status.labelMode}${clip.status.labelsLocked ? " (locked by a person)" : ""}`,
    study ? `Study ${studyRef}: ${goalMissing ? "GOAL NOT WRITTEN YET" : doc.question}` : "Not in a study.",
    doc.success ? `What good looks like: ${doc.success}` : "What good looks like: not written yet",
    `Label kinds: ${(doc.labels?.kinds || []).join(", ") || "none set"}${doc.labels?.howTo ? `\nHow to label: ${doc.labels.howTo}` : ""}`,
    `What they were trying to do: ${ctx.goal || "NOT GIVEN"}`,
    `What felt wrong: ${ctx.feelsWrong || "NOT GIVEN"}`,
    clip.request ? `Recorded for: ${clip.request}` : null,
    `Original video: ${clip.raw?.file || "missing"} · duration ${clip.durationSec ?? "?"} s`,
  ].filter(Boolean);
  console.log(lines.join("\n"));
  const asks = [...(goalMissing ? ["the study's goal (what it should find out)"] : []), ...(ctx.missing || []).map((k) => (k === "goal" ? "what they were trying to do" : "what felt wrong"))];
  if (asks.length) {
    console.log(`\nMissing context: ${asks.join("; ")}. Ask the person before drafting; a benchmark drafted against a guessed goal measures the wrong thing.`);
    process.exitCode = 2;
  }
}

async function sheet(o) {
  const q = new URLSearchParams();
  for (const k of ["from", "to", "fps", "cols", "width"]) if (o[k] != null) q.set(k, o[k]);
  const out = o.out || `${o.clip}-sheet.jpg`;
  await getJpeg(ds(o, `/sheet?${q}`), out);
  console.log(`Wrote ${out} (original video frames, each stamped with its time).`);
}

function normalizeDraft(raw, by, rawFile) {
  const list = Array.isArray(raw) ? raw : raw?.windows;
  if (!Array.isArray(list) || !list.length) throw new Error("The draft needs windows: [{kind, startSec, endSec, note?}, ...]");
  return list.map((w, i) => {
    const kind = String(w.kind || "").trim();
    const startSec = Number(w.startSec);
    const endSec = Number(w.endSec);
    if (!kind || !(endSec > startSec)) throw new Error(`Window ${i + 1} needs kind, startSec < endSec`);
    if (w.confirmed) throw new Error("An agent can't confirm windows; drafts are saved unconfirmed and a person confirms them.");
    // Extra attributes the study's scorer reads (e.g. "hand", "nearFace") ride along; confirmation never does.
    const extra = Object.fromEntries(
      Object.entries(w).filter(
        ([k, v]) => !["kind", "startSec", "endSec", "confirmed", "confirmedBy", "draftedBy", "agentCheck"].includes(k) && ["string", "number", "boolean"].includes(typeof v),
      ),
    );
    return { kind, startSec: Number(startSec.toFixed(3)), endSec: Number(endSec.toFixed(3)), ...extra, confirmed: false, draftedBy: by };
  });
}

async function save(o) {
  if (!o.by) throw new Error("--by <agent name> is required (who drafted this)");
  if (!o.windows) throw new Error("--windows <draft.json> is required");
  const { clip } = await getJson(ds(o, "/record"));
  refuseIfLocked(clip);
  const { events } = await currentEvents(o);
  const rawFile = clip.raw?.file || "raw";
  const doc = {
    ...(events || {}),
    labelMode: "event_windows",
    draftedFrom: [rawFile],
    draftedBy: o.by,
    windows: normalizeDraft(JSON.parse(fs.readFileSync(o.windows, "utf8")), o.by, rawFile),
  };
  delete doc.confirmedBy;
  delete doc.confirmedNoEvents;
  if (o.usable) {
    const [a, b] = String(o.usable).split(",").map(Number);
    if (!(b > a && a >= 0)) throw new Error("--usable takes start,end in seconds (start < end)");
    doc.usable = { startSec: a, endSec: b };
    const out = doc.windows.filter((w) => w.startSec < a - 0.02 || w.endSec > b + 0.02);
    if (out.length) throw new Error(`${out.length} drafted window(s) lie outside the usable footage ${a}–${b} s (first at ${out[0].startSec} s)`);
  }
  const res = await getJson(ds(o, "/events"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) });
  console.log(`Saved ${doc.windows.length} drafted window(s) on ${o.clip} (unconfirmed). Status: ${res.summary?.clipStatus?.status || "?"}.`);
  console.log(`Next: check each boundary (draft-gold.mjs strips), then a person reviews them: ${o.hub}/api/datasets/${o.clip}/label`);
}

async function strips(o) {
  const { events } = await currentEvents(o);
  const wins = windowsInOrder(events);
  if (!wins.length) throw new Error("No drafted windows to check yet (draft-gold.mjs save first)");
  const dir = o.out || `${o.clip}-strips`;
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= wins.length; i++) {
    const q = new URLSearchParams({ window: String(i) });
    if (o.pad) q.set("pad", o.pad);
    if (o.fps) q.set("fps", o.fps);
    q.set("width", o.width || "320"); // fingertips need room: 320 px tiles by default
    const out = path.join(dir, `window-${String(i).padStart(2, "0")}-${wins[i - 1].kind}.jpg`);
    await getJpeg(ds(o, `/sheet?${q}`), out);
    console.log(`${out}  ${wins[i - 1].kind} ${wins[i - 1].startSec}–${wins[i - 1].endSec} s`);
  }
  console.log("Top row: frames around IN; bottom row: around OUT; the outlined tile is the boundary. Move a boundary with `check --start/--end`.");
}

async function check(o) {
  if (!o.by) throw new Error("--by <agent name> is required");
  if (typeof o.verdict !== "boolean") throw new Error("Pass --ok (the boundaries sit on the right frames) or --unsure");
  const { clip } = await getJson(ds(o, "/record"));
  refuseIfLocked(clip);
  const { events } = await currentEvents(o);
  const wins = windowsInOrder(events);
  const w = wins[o.window - 1];
  if (!w) throw new Error(`No window ${o.window} (there are ${wins.length}, numbered from 1 in time order)`);
  if (Number.isFinite(o.start)) w.startSec = Number(o.start.toFixed(3));
  if (Number.isFinite(o.end)) w.endSec = Number(o.end.toFixed(3));
  if (!(w.endSec > w.startSec)) throw new Error("OUT must be after IN");
  w.confirmed = false;
  w.agentCheck = { ok: o.verdict, by: o.by, note: o.note || null, at: new Date().toISOString() };
  const doc = { ...events, windows: wins };
  delete doc.confirmedBy;
  await getJson(ds(o, "/events"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) });
  console.log(`Window ${o.window} (${w.kind} ${w.startSec}–${w.endSec} s): ${o.verdict ? "agent-checked ✓" : "agent unsure"}${o.note ? ` · ${o.note}` : ""}`);
}

const o = parse(process.argv.slice(2));
const run = { brief, sheet, save, strips, check }[o.cmd];
if (!run) {
  console.error(`Unknown command '${o.cmd}'. Use brief | sheet | save | strips | check.`);
  process.exit(1);
}
run(o).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
