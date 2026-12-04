# Ground-Truth Capture Protocol & Manual-First QA Runbook (v4.1)

> **Status (2026-12-04).** §0 (clip status) is current and applies to every clip.
> - The goal-file runbook in §4 is the older path for app studies. Its offline sweeps are a screen, not a ranking.
> - Settings and gesture remaps are now judged by exact tape replay (`study-experiment.mjs`, QA_STUDIES.md §4).
> - Promotion follows QA_STUDIES.md › Rules that keep results true.
> - For footage requests, use `expectedCounts` only when each recording follows an exact script.

This guide gets you from **1 clip (`IMG_7850`)** to a statistically solid **7-clip multi-scenario benchmark + holdout** in ~12 minutes—without frame-by-frame manual labeling on new clips.

New footage is recorded into **QA studies** (one question each, e.g. `telescope/motor/select-dismiss`), each with its own page, footage requests and experiment log: see [QA_STUDIES.md](./QA_STUDIES.md). The clip-status rules below apply to every clip, in a study or not.

---

## 0. When a clip counts: clip status

Every scoring run works out each clip's status from its files and fingerprints. Nothing is stored, so it can't go stale. List them any time with `node scripts/eval-footage.mjs --clip-status`.

| Status | Meaning | How runs treat it |
| --- | --- | --- |
| **VALID** | Original video intact; gold labels confirmed by a person and unchanged since; mirror recorded; label rubric passed; promoted to `verified/` | Counts toward official verdicts |
| **INCOMPLETE** | Something is still missing (no labels, not confirmed, mirror not recorded, rubric not run, still in `untagged/` or `staging/`) | Scored, but every verdict says "exploratory only" and names the missing piece |
| **INVALID** | Trust is broken: the original video changed, the labels changed after a person confirmed them, or `events.json` says it was drafted from the live trace or overlay | Excluded until redone |

Every gate, sweep and goal report prints each clip's status and the fingerprint of the labels it scored against, so a result always says what data it stood on.

**The gold pass.** Labels (IN/OUT of every gesture) come from the original video only, never from what the system did:

- **Recording:** keeps the original camera video (`raw.webm`, unmirrored, no overlays) separate from the overlay video, the live trace and the session metadata.
- **Forge:** drafts frame labels from `raw.*` with the Apple Vision oracle.
- **Studio:** hides the recorded overlay and every live-trace score until the labels are locked, so whoever marks IN/OUT can't see where the system fired.
- **Locking:** a passed spot-check (frame labels) or confirming every event window records the sha256 of the exact labels file. Editing that file afterwards turns the clip INVALID until a person confirms it again.

---

## 1. Blind 50-Frame Spot-Check on `IMG_7850` (~3 Minutes — Do First!)

1. Start `:8770` (`make`) and open:
   ```
   http://127.0.0.1:8770/api/datasets/telescope-hand-gestures-01/spotcheck
   ```
2. Judge 50 frames **strictly blind** (zero Apple Vision / MediaPipe ratios displayed):
   - Keys: **`R`** (Rest) · **`P`** (Palm) · **`1`** (Pinch) · **`2`** (Double Pinch) · `←/→` navigate · click the full frame to aim the 3.5× fingertip loupe.
   - About 35 of the 50 frames sit 1–2 frames inside a gesture change, where both neighbours share the label, so a boundary labeled 2+ frames early or late shows up as a disagreement. The rest are flagged edge cases and a few exact boundary frames.
   - **±1-frame tolerance** applies only on those exact boundary frames.
3. Click **Finish & Score** (enters your name → writes `audit/human_spotcheck.json`).
   - **Pass bar `>= 90%`**: Answer key is validated and the labels are locked. Fixing a disagreed frame afterwards unlocks them (the clip reads INVALID) until a new spot-check passes, so fix disagreements first if you plan to.
   - **Fail `< 90%`**: Relabel boundaries in `timeline.json` before trusting sweeps on `IMG_7850`.

---

## 2. Scripted Capture Sheet (Record 6 New Clips in ~10 Minutes via `● Rec Test`)

Record each clip either in **Studio Gym or Sandbox** (`http://127.0.0.1:8770/studio/?tab=gym`, **`● Rec Test`**) or **inside the app itself**: in `/motor`, pick the clip id in the Record row under the tracker preview, press Record, perform the script, press Stop. Any app can add the same thing with `useSessionRecorder` from `@spatial-tracker/sdk/capture`.

Both save into `~/.spatial-tracker/datasets/untagged/<id>/`:
- `raw.webm`: the original camera image, the only input to labels
- `overlay.webm` and `live_trace.jsonl`: what the app showed and did
- `session_meta.json` and `manifest.json`: project, app commit and SDK build, hub commit, defaults snapshot, camera source, mirror, script clip id, split

Recording in the app files the clip under the goal's id and sets its split and mirror automatically. A second take under an id that already exists is saved with a numeric suffix, and the goal keeps scoring the first take, so delete the bad take in Studio before re-recording.

> **Why ≥20 Selects & ≥10 Dismisses?** With only 6 selects, a 90% system passes 6-for-6 only 53% of the time and a 70% system still passes 12% of the time. Pooling **≥20 selects** (`<= 2 misses`) and **≥10 dismisses** (`<= 1 miss`) across clips separates real wins from luck.

| # | Dataset ID | Split | Length | Scripted Actions (Count Aloud / Pause ~1.5s Between Actions) | Positive & Negative Coverage |
| :---: | :--- | :---: | :---: | :--- | :--- |
| 1 | `telescope-hand-gestures-01` | `train` | 57s | *(Already recorded: `IMG_7850` — 12 pans, 6 zooms, 3 soft-palm zones)* | Pan, Zoom, Soft-Palm, Negative Select/Dismiss |
| 2 | `rest-and-idle` | `train` | 60s | 20s hands resting on lap/desk · 15s typing/fidgeting · 15s touching face/glasses · 10s arms crossed | **`rest`**, Negative Pan/Zoom/Select/Dismiss |
| 3 | `select-dismiss-desk` | `train` | 90s | **10 deliberate Depth Push selects** (~2s each, clear push & pull-back) · **6 deliberate Head Shake dismisses: 3 with hands down, 3 with the aiming hand raised near the face** · **6 casual waves & glances** (must NOT trigger!) · **2 two-hand pans where one hand passes in front of the face, head still** (must NOT dismiss) · **2 slow leans toward the camera with hands still, no push** (must NOT select) | **+10 Select, +6 Dismiss**, Negative Select/Dismiss, hand-over-face, body lean |
| 4 | `select-dismiss-standing` | `train` | 75s | Stand **2–3 m** from camera: **10 deliberate Depth Push selects** · **4 deliberate Head Shake dismisses** · 4 1H pans · 3 2H zooms | **+10 Select, +4 Dismiss**, Far Distance |
| 5 | `bystander-1p-lock` | `train` | 60s | Operator aims & does 4 1H pans + 2 2H zooms while a **2nd person walks behind & waves both hands**; then operator lowers hands for 10s while bystander waves | **Bystander Zero-Hijack** |
| 6 | `dim-room-stress` | `train` | 60s | Low-light room (lamps off / deck dusk): 4 1H pans · 3 2H zooms · **4 deliberate selects** · **2 deliberate dismisses** | **Low-Light +4 Select, +2 Dismiss** |
| 7 | `holdout-01` | **`holdout`** | 75s | **Different day, lighting, or 2nd person** — NEVER used during tuning! 10s rest · 4 1H pans · 3 2H zooms · **6 deliberate selects** · **4 deliberate dismisses** · 4 casual waves/glances | **Held-Out Regression Tripwire** |

*(Total training pool: **24 selects** + **12 dismisses** + rest + bystander + far + dim + soft palms!)*

Why the extra moments in clip 3: on IMG_7850 a hand passing in front of the face during a pan produced the phantom dismiss (the face yaw reading jumps 0 -> 45 deg when occluded), and leaning toward the camera with still hands produced a phantom Depth Push select. Label the hand-over-face pans as `negative_dismiss` and the leans as `negative_select`. The three shakes with a hand near the face measure the cost of the staged fix (`telescope/.local-data/qa-candidates/face-occlusion-dismiss/`), which ignores shakes within 700 ms of a hand over the face.

---

## 3. Labeling New Clips with Lightweight Event Windows (`events.json`)

New clips **do NOT require frame-by-frame tagging**. Draft `events.json` from **the video and the capture script, never from the model's trace**: a trace-drafted file only has windows where the model fired, so its misses would never count. **Will confirms every window** (holdout included!) and records the scripted counts; the rubric refuses to verify a clip whose window counts don't match `scriptedCounts`.

`events.json` always wins over the `timeline.json` that Forge drafts from the Apple Vision oracle for every new clip, so that draft is never scored as truth. `evalDefaults.mirror` must match how the camera was recorded (offline replay sends the same mirror flag to the hub, hand builder and engine that `/motor` does).

```json
{
  "schemaVersion": "1.0",
  "labelMode": "event_windows",
  "durationSec": 75.2,
  "fps": 30,
  "confirmedBy": "Will",
  "draftedFrom": ["raw.webm", "capture script"],
  "scriptedCounts": { "select": 10, "dismiss": 6 },
  "windows": [
    { "id": "SEL-01", "kind": "select", "startSec": 4.2, "endSec": 6.1, "confirmed": true, "confirmedBy": "Will" },
    { "id": "NEG-01", "kind": "negative_select", "startSec": 12.0, "endSec": 15.0, "confirmed": true, "confirmedBy": "Will" },
    { "id": "DIS-01", "kind": "dismiss", "startSec": 28.5, "endSec": 30.2, "confirmed": true, "confirmedBy": "Will" },
    { "id": "PAN-01", "kind": "pinch", "startSec": 35.0, "endSec": 38.5, "confirmed": true, "confirmedBy": "Will" },
    { "id": "RST-01", "kind": "rest", "startSec": 60.0, "endSec": 75.0, "confirmed": true, "confirmedBy": "Will" }
  ]
}
```

`draftedFrom` says where the windows came from. Naming the live trace, overlay or a replay there makes the clip INVALID. Saving with every window confirmed by a person locks the file (`audit/labels_lock.json`).

Save via `POST http://127.0.0.1:8770/api/datasets/<id>/events` and mark holdout clips via:
```bash
curl -X POST http://127.0.0.1:8770/api/datasets/holdout-01/meta \
  -H 'Content-Type: application/json' -H 'X-SpatialTracker: control' \
  -d '{"datasetSplit":"holdout","evalDefaults":{"mirror":1,"scenarioTag":"holdout-01"}}'
```

Imported footage (like `IMG_7850`) has no recorded mirror. Set it once so the clip can become VALID, for example `-d '{"evalDefaults":{"mirror":0,"scenarioTag":"seated-desk"}}'` on `/api/datasets/telescope-hand-gestures-01/meta`. The scripts currently assume unmirrored for this clip.

---

## 4. Manual-First QA & Promotion Runbook (Run Once by Hand Before Automating)

All offline commands run from `spatial-tracker/` against the project's goal file, which names the train clips, the holdout, the pass/fail checks, the declared tunables, and the project's defaults file (`baselineRecipe`). Offline replay is deterministic, so the goal's declared margins (`minRegressionMargin`, `minImprovementMargin` / `hypothesisMetrics.minGain`) carry the decision there.

```bash
G=../telescope/qa/motor.goal.json

# Score the project's current defaults on every train clip
node scripts/eval-footage.mjs --goal $G

# Gate one candidate settings file against the defaults (all train clips, one verdict)
node scripts/eval-footage.mjs --goal $G --candidate my-candidate.recipe.json --hypothesis phantomSelects

# Gated sweep over goal.tunables, one setting at a time; eligible recipes are written to --out
node scripts/eval-footage.mjs --goal $G --sweep --hypothesis phantomSelects --out /tmp/sweep

# Code change on a branch, same settings, scored on every train clip
node scripts/eval-footage.mjs --goal $G --compare-refs main,feat/new-smoother --hypothesis phantomSelects

# Final tripwire only, never during tuning (regressions only; gains are not required here)
node scripts/eval-footage.mjs --goal $G --candidate my-candidate.recipe.json --hypothesis phantomSelects --eval-holdout

# Code idea without a commit: copy src/ to /tmp/my-idea/src, edit it, score it (never promotable)
node scripts/eval-footage.mjs --goal $G --candidate-src /tmp/my-idea --hypothesis phantomDismisses --allow-dirty

# Was the explanation right? Write thesis.json first (what the footage shows, why, which events must
# vanish where, which real events must keep firing), then judge the trial against it
node scripts/eval-footage.mjs --goal $G --candidate-src /tmp/my-idea --thesis thesis.json --allow-dirty

# Which clips count right now, and why not
node scripts/eval-footage.mjs --clip-status

# Offline vs live: replay one clip at a recorded live run's frame timing, with a pipeline-lag model
node scripts/eval-footage.mjs telescope-hand-gestures-01 --full-stack --recipe ../telescope/src/lib/tracker-project.defaults.json \
  --cadence-from <live trace.json> --lag-ms 166 --out /tmp/cadence
```

The thesis check is separate from the gate and never changes it. The gate asks "better and safe to ship?". The thesis check asks "did the trial change exactly the predicted events and nothing else?". Its verdicts are:
- `SUPPORTED`
- `CONSISTENT_UNTESTED`: the footage has no real events the trial could have broken
- `SIDE_EFFECTS`
- `MISSED_TARGET`
- `BROKE_REAL_EVENTS`
- `NO_EFFECT`
- `OBSERVATION_NOT_REPRODUCED`

Each run is appended to `<thesis>.runs.jsonl` with the thesis file's sha256, so a thesis edited after seeing results is flagged.

A hypothesis metric must have its footage (`hypothesisMetrics.<m>.requiresCoverage`, e.g. both real and must-not-fire dismisses for `phantomDismisses`); otherwise the verdict is `BLOCKED_MISSING_DATA`, because cutting phantom dismisses means nothing until a clip proves real dismisses still fire. Code changes are judged offline only when every changed file is part of the replay bundle (read from esbuild's metafile); anything else returns `REQUIRES_STAGE2_LIVE`.

What offline replay can and can't see (measured on IMG_7850 against the attempt-002 live runs): it reproduces which pan/zoom events land and the phantom dismiss; with ~150 ms of lag it reproduces live onset timing. It does not reproduce live release timing (in that live run releases were ~200 ms slower than onsets) or live flickers. Both trace scoring paths were checked and give the same result, so the gap is real for that run, but its cause is unconfirmed: it rests on one live run from an unrecorded code state with hub-stored settings. Judge release feel and flicker in Stage 2.

Verdicts: `REJECTED_REGRESSION` (a pass/fail check got worse, broke a target the defaults already pass, or went missing), `WITHIN_NOISE` (no gain big enough on the hypothesis metric; `measuredEffect: false` means the clips can't see the change at all, so judge it live), `ELIGIBLE_FOR_HOLDOUT_AND_LIVE_CHECK`. `promotable` is only true when no train clip was skipped, every scored clip's labels are human-verified, and both repos were on clean commits.

1. **Step 0 — Clean Commits**: Commit cleanly so both repos have empty `git status --porcelain`, and restart `:8770` (`make`) so `/api/health` reports the matching `gitCommit` (`gitDirty: false`). Official runs refuse dirty trees and a hub running different `service/` code; `--allow-dirty` is for scratch runs and is never promotable.
2. **Hub drift**: every goal run lists settings in the defaults file that are missing or different in the hub's stored project copy. Re-registering keeps that stored copy (it only refreshes `manifestDefaults`), so a defaults change does not reach it by itself. After a defaults change: open `/motor` once so it re-registers the current manifest, then `curl -X PATCH http://127.0.0.1:8770/api/projects/telescope -H 'Content-Type: application/json' -d '{"reset":true}'` (reset copies `manifestDefaults`). Do this before live checks and after every promotion merges.
3. **Noise floor (live Stage 2 only)**: offline replay has zero run-to-run noise. Live Chrome runs do: run unchanged defaults `N = 3–5` times, and compare candidates with the **same `N`** and **same `SCORER_VERSION`**. (`sim-suite.mjs --repeat` is not built yet.)
4. **Manual Stage-1 vs. Stage-2 sanity check**: before trusting offline sweeps, compare offline vs live ranking AND offline vs live `select`/`dismiss` hits for the current defaults. If they disagree, fix Stage 1 before sweeping.
5. **Holdout Tripwire + 2-Minute Live Feel Check**:
   - Run the candidate on the holdout (`--eval-holdout`) as a regression tripwire.
   - Run a **2-minute live interactive session** on `/motor` with the candidate active (aim, pans, zooms, selects, dismisses, rest) and save it via `● Rec Test` into `untagged/`.
   - Rotate the holdout only **occasionally** (using a fresh scripted clip matching `holdout-01`'s event counts—not after every single promotion).
6. **Promotion = Git PR (Rollback = `git revert`)**: update the single defaults file (`telescope/src/lib/tracker-project.defaults.json`) on a feature branch and open a PR linking the gate output, holdout check, and live-session dataset ID. After merge, reset the hub's stored copy (step 2).
7. **Smoothing settings** (`minCutoffHz`, `betaSpeed`, `deadzone`) change pointer feel, which no pass/fail check measures yet; the sweep reports them as `measuredEffect: false`. Judge them in the live check.
8. **3-Candidate Utility Audit**: After 3 candidates, ask: *Did any verdict change what we shipped, and did it agree with how the 2-minute live check felt?* If it disagreed twice, fix `motor.goal.json` before building any Phase 2 dashboards.
