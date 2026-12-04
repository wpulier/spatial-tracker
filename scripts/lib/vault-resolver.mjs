/**
 * Shared Zero-Dependency Vault & Git Identity Resolver for QA Scripts.
 *
 * Used by `eval-footage.mjs`, `goal-evaluator.mjs`, and consumer scripts (`sim-footage.mjs`,
 * `sim-suite.mjs`) so every tool resolves Vault dataset IDs, git commits, and running
 * `:8770` server identity identically without duplicating paths or shell calls.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STAGES = ["verified", "staging", "untagged"];

export function resolveVaultDir(override = null) {
  if (override) return path.resolve(String(override));
  if (process.env.SPATIAL_TRACKER_DATASETS_DIR) {
    return path.resolve(process.env.SPATIAL_TRACKER_DATASETS_DIR);
  }
  const base = process.env.SPATIAL_TRACKER_DATA_DIR
    ? path.resolve(process.env.SPATIAL_TRACKER_DATA_DIR)
    : path.join(os.homedir(), ".spatial-tracker");
  return path.join(base, "datasets");
}

function readJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

// QA studies keep recordings in <vault>/projects/<project>/<surface>/<study>/footage/<clip>/ (docs/QA_STUDIES.md).
function listStudyClipDirs(vaultDir, studyRef = null) {
  const root = path.join(vaultDir, "projects");
  if (!fs.existsSync(root)) return [];
  const want = studyRef ? String(studyRef).split("/").filter(Boolean) : null;
  if (want && want.length !== 3) throw new Error(`--study takes <project>/<surface>/<study> (got '${studyRef}')`);
  const subdirs = (d) =>
    fs.existsSync(d)
      ? fs
          .readdirSync(d, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith("."))
          .map((e) => e.name)
          .sort()
      : [];
  const out = [];
  for (const p of want ? [want[0]] : subdirs(root)) {
    for (const s of want ? [want[1]] : subdirs(path.join(root, p))) {
      for (const st of want ? [want[2]] : subdirs(path.join(root, p, s))) {
        const footage = path.join(root, p, s, st, "footage");
        for (const c of subdirs(footage)) out.push(path.join(footage, c));
      }
    }
  }
  return out;
}

/** The study a clip folder belongs to, from its location. */
function studyOfDir(dir, vaultDir) {
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  const rel = path.relative(real(path.join(vaultDir, "projects")), real(dir));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  return parts.length === 5 && parts[3] === "footage" ? { projectId: parts[0], surface: parts[1], id: parts[2] } : null;
}

export function studyDirFor(studyRef, opts = {}) {
  const parts = String(studyRef || "").split("/").filter(Boolean);
  if (parts.length !== 3 || !parts.every((x) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(x))) {
    throw new Error(`A study is <project>/<surface>/<study> in lowercase (got '${studyRef}')`);
  }
  return path.join(resolveVaultDir(opts.vaultDir), "projects", ...parts);
}

function detectVideoInDir(dir) {
  for (const name of ["playback.mp4", "raw.mp4", "raw.mov", "raw.webm", "_playback.mp4"]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  const imgFrames = path.join(dir, "IMG_7850_frames", "_playback.mp4");
  if (fs.existsSync(imgFrames)) return imgFrames;
  return null;
}

/**
 * Resolves a bare Vault ID (`telescope-hand-gestures-01`), `vault:<id>`, or filesystem
 * path (`dir`, `timeline.json`, `gesture_timeline.json`, or `events.json`) into one
 * normalized descriptor.
 */
export function resolveDatasetRef(idOrPath, opts = {}) {
  const raw = String(idOrPath || "").trim();
  if (!raw) throw new Error("Empty dataset reference.");
  const vaultDir = resolveVaultDir(opts.vaultDir);

  let dir = null;
  let stage = "external";
  let timelinePath = null;
  let eventsPath = null;

  const vaultId = raw.startsWith("vault:") ? raw.slice("vault:".length).trim() : raw;
  const looksLikeBareId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(vaultId) && !fs.existsSync(raw);

  if (raw.startsWith("vault:") || looksLikeBareId) {
    for (const st of STAGES) {
      const cand = path.join(vaultDir, st, vaultId);
      if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
        // An alias left by adopting the clip into a study resolves to the study clip.
        const isAlias = fs.lstatSync(cand).isSymbolicLink();
        dir = isAlias ? fs.realpathSync(cand) : cand;
        stage = st;
        break;
      }
    }
    if (!dir) {
      const inStudy = listStudyClipDirs(vaultDir).find((d) => path.basename(d) === vaultId);
      if (inStudy) dir = inStudy;
    }
    if (!dir) {
      throw new Error(`Vault dataset '${vaultId}' not found under ${vaultDir}/{verified,staging,untagged} or any study's footage/`);
    }
  } else {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) {
      throw new Error(`Dataset path not found: ${abs}`);
    }
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      dir = path.dirname(abs);
      if (path.basename(abs) === "events.json") eventsPath = abs;
      else timelinePath = abs;
    } else {
      dir = abs;
    }
    // Infer stage if path happens to sit inside the Vault
    for (const st of STAGES) {
      const prefix = path.join(vaultDir, st) + path.sep;
      if (dir.startsWith(prefix)) {
        stage = st;
        break;
      }
    }
  }

  if (!timelinePath) {
    for (const cand of [path.join(dir, "timeline.json"), path.join(dir, "gesture_timeline.json")]) {
      if (fs.existsSync(cand)) {
        timelinePath = cand;
        break;
      }
    }
  }
  if (!eventsPath && fs.existsSync(path.join(dir, "events.json"))) {
    eventsPath = path.join(dir, "events.json");
  }

  const manifest = readJsonSafe(path.join(dir, "manifest.json")) || {};
  const study = studyOfDir(dir, vaultDir);
  if (study) {
    // Study clips never move between stage folders; the manifest records the stage.
    stage = ["untagged", "staging", "verified"].includes(manifest.stage) ? manifest.stage : "untagged";
  }
  const spotcheck = readJsonSafe(path.join(dir, "audit", "human_spotcheck.json"));
  const eventsDoc = readJsonSafe(eventsPath);
  const id = manifest.id || path.basename(dir);
  // Human-confirmed events.json wins: Forge drafts timeline.json from a model oracle for every new clip.
  const labelMode = eventsPath ? "event_windows" : timelinePath ? "frame_exact" : "unlabeled";
  const datasetSplit = String(manifest.datasetSplit || "train").toLowerCase() === "holdout" ? "holdout" : "train";
  const defaultMirror = id === "telescope-hand-gestures-01" ? 0 : 1;
  const rawEd = manifest.evalDefaults && typeof manifest.evalDefaults === "object" ? manifest.evalDefaults : {};
  const evalDefaults = {
    mirror: Number(rawEd.mirror ?? defaultMirror) === 0 ? 0 : 1,
    scenarioTag: rawEd.scenarioTag || (id === "telescope-hand-gestures-01" ? "seated-desk" : null),
  };

  // A person must have checked the labels that are actually scored: the frame spot-check covers
  // timeline.json, and event windows are confirmed one by one.
  let humanVerified = false;
  let goldBy = null;
  if (
    labelMode === "frame_exact" &&
    spotcheck &&
    spotcheck.passed &&
    Number(spotcheck.agreementPct) >= 90 &&
    Number(spotcheck.totalChecked) > 0 &&
    isPerson(spotcheck.reviewedBy)
  ) {
    humanVerified = true;
    goldBy = "person";
  } else if (labelMode === "event_windows" && eventsDoc) {
    goldBy = eventsGoldBy(eventsDoc);
    humanVerified = goldBy !== null;
  }

  return {
    id,
    stage,
    dir,
    title: manifest.title || id,
    study,
    labelMode,
    datasetSplit,
    evalDefaults,
    humanVerified,
    goldBy,
    videoPath: detectVideoInDir(dir),
    timelinePath,
    eventsPath,
  };
}

/** Same rules as service/datasets/clip_status.py (_is_person, confirmer_kind, events_gold_by). */
const AGENT_REVIEWERS = ["agent", "auto", "ai", "claude", "codex", "antigravity", "gemini", "gpt", "chatgpt", "copilot", "cursor"];
const AGENT_PREFIX = "agent:";
export function isPerson(name) {
  const rev = String(name ?? "").trim().toLowerCase();
  return Boolean(rev) && !AGENT_REVIEWERS.includes(rev) && !rev.startsWith(AGENT_PREFIX);
}
/** "person"; "agent" for an AI a named person asked to check (confirmedBy "agent:<name>" + delegatedBy); else null. */
export function confirmerKind(name, delegatedBy) {
  const rev = String(name ?? "").trim();
  if (isPerson(rev)) return "person";
  if (rev.toLowerCase().startsWith(AGENT_PREFIX) && rev.length > AGENT_PREFIX.length && isPerson(delegatedBy)) return "agent";
  return null;
}
/** Who confirmed every event window: "person", "agent" (any window), or null when they aren't all confirmed. */
export function eventsGoldBy(doc) {
  if (!doc || typeof doc !== "object") return null;
  const wins = Array.isArray(doc.windows) ? doc.windows : [];
  if (!wins.length) return doc.confirmedNoEvents ? confirmerKind(doc.confirmedBy, doc.delegatedBy) : null;
  const kinds = new Set();
  for (const w of wins) {
    if (!w || typeof w !== "object" || !w.confirmed) return null;
    const k = confirmerKind(w.confirmedBy || doc.confirmedBy, doc.delegatedBy);
    if (!k) return null;
    kinds.add(k);
  }
  return kinds.has("agent") ? "agent" : "person";
}

// Fingerprints. `rawSha256` in older manifests is vault.py's sha256 of the first 8 MB, cut to 16 hex.
const hashMemo = new Map();
function fileHash(file, { prefixBytes = null } = {}) {
  const st = fs.statSync(file);
  const key = `${file}|${st.size}|${st.mtimeMs}|${prefixBytes ?? "full"}`;
  if (hashMemo.has(key)) return hashMemo.get(key);
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let remaining = prefixBytes ?? Infinity;
    while (remaining > 0) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, remaining), null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      remaining -= n;
    }
  } finally {
    fs.closeSync(fd);
  }
  const hex = h.digest("hex");
  const out = prefixBytes ? hex.slice(0, 16) : hex;
  hashMemo.set(key, out);
  return out;
}

/** sha256 of a labels file's exact bytes; the value the confirmation lock records. */
export function labelsFileSha256(file) {
  return file && fs.existsSync(file) ? fileHash(file) : null;
}

/**
 * Clip status, derived from the clip's files on every run (never stored, so it can't go stale):
 *   VALID       original video intact, gold labels confirmed by a person and unchanged since, mirror known,
 *               rubric passed, promoted to verified/
 *   INCOMPLETE  something is still missing; scores on it are exploratory only
 *   INVALID     trust is broken (video changed, labels changed after confirmation, labels drafted from the
 *               system's own output); the clip is excluded until it is redone
 */
export function computeClipStatus(ref) {
  const dir = ref.dir;
  const manifest = readJsonSafe(path.join(dir, "manifest.json")) || {};
  const invalid = [];
  const incomplete = [];
  const notes = [];

  const rawFile = ["raw.mov", "raw.mp4", "raw.webm", "raw.mkv"].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p)) || null;
  if (!rawFile) {
    incomplete.push("no original video (raw.*) in the clip folder");
  } else if (manifest.rawSha256Full) {
    if (fileHash(rawFile) !== manifest.rawSha256Full) invalid.push("the original video changed after it was recorded");
  } else if (manifest.rawSha256) {
    if (fileHash(rawFile, { prefixBytes: 8_000_000 }) !== manifest.rawSha256) invalid.push("the original video changed after it was recorded");
  } else {
    incomplete.push("the original video has no fingerprint in manifest.json");
  }

  const eventsDoc = ref.eventsPath ? readJsonSafe(ref.eventsPath) : null;
  const draftedFrom = [].concat(eventsDoc?.draftedFrom || []).map(String);
  const tainted = draftedFrom.filter((s) => /trace|overlay|replay|live|eval/i.test(s));
  if (tainted.length) {
    invalid.push(`labels were drafted from the system's own output (${tainted.join(", ")}); gold labels come from the original video only`);
  } else if (ref.labelMode === "event_windows" && draftedFrom.length === 0) {
    // Self-declared, so it can't prove the source; it makes the labeller state it on the record.
    incomplete.push('events.json doesn\'t say what its windows were drafted from (set "draftedFrom", e.g. ["raw.webm", "capture script"])');
  }

  const labelsFile = ref.labelMode === "event_windows" ? ref.eventsPath : ref.labelMode === "frame_exact" ? ref.timelinePath : null;
  const labelsSha256 = labelsFileSha256(labelsFile);
  let labelsLocked = false;
  if (!labelsFile) {
    incomplete.push("no labels yet");
  } else if (!ref.humanVerified) {
    incomplete.push(
      ref.labelMode === "event_windows"
        ? "event windows aren't all confirmed by a person yet"
        : "labels were drafted by a model and haven't passed a human spot-check yet",
    );
  } else {
    const lock =
      ref.labelMode === "event_windows"
        ? readJsonSafe(path.join(dir, "audit", "labels_lock.json"))
        : readJsonSafe(path.join(dir, "audit", "human_spotcheck.json"));
    if (!lock?.labelsSha256) incomplete.push("labels were confirmed before confirmations were locked; confirm them again to lock them");
    else if (lock.labelsSha256 !== labelsSha256) invalid.push(`${path.basename(labelsFile)} changed after a person confirmed it; confirm it again`);
    else labelsLocked = true;
  }
  const goldBy = ref.humanVerified ? ref.goldBy || "person" : null;
  if (goldBy === "agent") notes.push(`gold checked by an AI (${eventsDoc?.confirmedBy || "agent"}) at ${eventsDoc?.delegatedBy}'s request, not by a person`);

  const ed = manifest.evalDefaults;
  if (!ed || ed.mirror === undefined || ed.mirror === null) {
    incomplete.push(`mirror wasn't recorded (assuming ${ref.evalDefaults.mirror ? "mirrored" : "unmirrored"}); set evalDefaults.mirror`);
  }

  const rubric = readJsonSafe(path.join(dir, "audit", "rubric_report.json"));
  if (!rubric) incomplete.push("the label rubric hasn't run on this clip");
  else if (rubric.passed === false) {
    const failed = (rubric.checks || []).filter((c) => c && c.passed === false).map((c) => c.id);
    incomplete.push(`label rubric failed${failed.length ? ` (${failed.join(", ")})` : ""}`);
  }

  if (ref.stage !== "verified") incomplete.push(`still in ${ref.stage}/ (not promoted to verified)`);

  if (!fs.existsSync(path.join(dir, "session_meta.json"))) notes.push("imported footage: no recording metadata");
  if (!fs.existsSync(path.join(dir, "live_trace.jsonl"))) notes.push("no live trace, so live vs offline can't be compared");

  const status = invalid.length ? "INVALID" : incomplete.length ? "INCOMPLETE" : "VALID";
  return {
    id: ref.id,
    stage: ref.stage,
    status,
    reasons: [...invalid, ...incomplete],
    notes,
    labelMode: ref.labelMode,
    labelsFile: labelsFile ? path.basename(labelsFile) : null,
    labelsSha256,
    // Same rule as clip_status.py: someone confirmed these exact labels (the approved benchmark).
    labelsLocked,
    // "person", or "agent" when an AI checked them at a named person's request (shown wherever results are).
    goldBy,
  };
}

export function listVaultDatasets(opts = {}) {
  const vaultDir = resolveVaultDir(opts.vaultDir);
  const stages = opts.stage ? [opts.stage] : STAGES;
  const out = [];
  for (const dir of listStudyClipDirs(vaultDir, opts.study || null)) {
    try {
      const ref = resolveDatasetRef(dir, { vaultDir });
      if (opts.stage && ref.stage !== opts.stage) continue;
      if (opts.split && ref.datasetSplit !== opts.split) continue;
      out.push(ref);
    } catch {
      // Ignore broken folders
    }
  }
  if (opts.study) return out;
  for (const st of stages) {
    const stDir = path.join(vaultDir, st);
    if (!fs.existsSync(stDir)) continue;
    for (const ent of fs.readdirSync(stDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      // Symlinked entries are aliases of clips adopted into studies; they're listed from the study.
      if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith(".")) continue;
      try {
        const ref = resolveDatasetRef(path.join(stDir, ent.name), { vaultDir });
        if (opts.split && ref.datasetSplit !== opts.split) continue;
        out.push(ref);
      } catch {
        // Ignore broken folders
      }
    }
  }
  return out;
}

/**
 * Inspects a git repository's exact HEAD commit, dirty status, and `service/` tree hash
 * so caches and official attempts can never silently lie about what code produced them.
 */
export function getGitRepoState(repoDir) {
  const cwd = path.resolve(repoDir);
  const runGit = (args) => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const commitFull = runGit(["rev-parse", "HEAD"]);
  const commit = commitFull ? commitFull.slice(0, 12) : null;
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"]);
  const statusOut = runGit(["status", "--porcelain"]);
  const dirty = Boolean(statusOut);
  const serviceTree = runGit(["rev-parse", "HEAD:service"]);

  let dirtyHash = null;
  if (dirty) {
    const diffOut = runGit(["diff", "HEAD"]) || "";
    dirtyHash = crypto
      .createHash("sha1")
      .update(statusOut + "\n" + diffOut)
      .digest("hex")
      .slice(0, 12);
  }
  const serviceDirtyOut = runGit(["status", "--porcelain", "--", "service/"]) || "";
  let serviceCodeHash = serviceTree ? serviceTree.slice(0, 16) : "noservice";
  if (serviceDirtyOut) {
    const serviceDiff = runGit(["diff", "HEAD", "--", "service/"]) || "";
    serviceCodeHash =
      serviceCodeHash +
      "-dirty-" +
      crypto.createHash("sha1").update(serviceDirtyOut + "\n" + serviceDiff).digest("hex").slice(0, 10);
  }

  return {
    repoDir: cwd,
    commit,
    commitFull,
    branch,
    dirty,
    dirtyFiles: statusOut ? statusOut.split(/\r?\n/).filter(Boolean) : [],
    dirtyHash,
    serviceTreeHash: serviceTree ? serviceTree.slice(0, 16) : null,
    serviceCodeHash,
  };
}

/**
 * Verifies that the live `:8770` server's boot commit matches the expected candidate commit
 * (v4.1 Build Note #2: never score yesterday's server as today's commit!).
 */
export async function verifyRunningHubCommit(trackerUrl, expectedCommit, opts = {}) {
  const allowDirty = Boolean(opts.allowDirty);
  const res = await fetch(`${String(trackerUrl).replace(/\/+$/, "")}/api/health`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`:8770 /api/health returned HTTP ${res.status}`);
  }
  const health = await res.json();
  const runningCommit = health.gitCommitFull || health.gitCommit || null;
  const runningDirty = Boolean(health.gitDirty);
  const runningServiceTree = health.serviceTreeHash || null;

  if (!allowDirty) {
    if (!runningCommit) {
      throw new Error(
        "Running :8770 server does not report gitCommit in /api/health. Restart :8770 (`make`) so commit identity is verified.",
      );
    }
    if (runningDirty) {
      throw new Error(
        `Running :8770 server (pid=${health.pid}, commit=${health.gitCommit}) was started from a dirty working tree. Commit cleanly and restart :8770, or pass --allow-dirty for scratch runs.`,
      );
    }
    if (expectedCommit) {
      const exp = String(expectedCommit).trim();
      // A ref that only changes replayed pure-TS files shares the hub's service/ tree, so the
      // landmarks it needs are identical even though the commit differs.
      const expTree = opts.expectedServiceTree ? String(opts.expectedServiceTree).trim() : null;
      const treeMatches = Boolean(expTree && runningServiceTree && expTree === runningServiceTree);
      const matches = treeMatches || runningCommit.startsWith(exp) || exp.startsWith(runningCommit);
      if (!matches) {
        throw new Error(
          `Running :8770 server commit mismatch! Running=${runningCommit.slice(0, 12)} (started ${health.startedAtIso}), expected=${exp.slice(0, 12)}. Restart :8770 on the candidate commit first.`,
        );
      }
    }
  }
  return {
    ok: true,
    health,
    runningCommit,
    runningDirty,
    runningServiceTree,
  };
}
