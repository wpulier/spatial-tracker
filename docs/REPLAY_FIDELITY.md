# Replay fidelity: replaying exactly what happened live

A replay is only worth anything if it behaves like the live app. If it doesn't, an experiment ranks
settings for a tracker nobody uses. This page covers how replays are made exact, what "exact" covers,
how it's checked, and what we learned on the way. It's linked from [QA_STUDIES.md](QA_STUDIES.md).

## The rule

**A run says how close to live it is, and only runs that are provably live-equivalent rank settings.**

| Fidelity | Run kind | What it is | When it's equal to live |
| --- | --- | --- | --- |
| **exact** | `tape-replay` | The recorded **engine tape** replayed through the same engine code, with settings changed or not | Always, for the same hand data. Checked byte for byte on every recording (`tape-replay.mjs check`) |
| **as-if-live** | `sim-live` | The real app (Studio Gym or the app's `?simDataset=` driver) playing the recording in Chrome | Same models and engine as live; the frames are the recording's (compressed, and only the frames the recorder kept) |
| **approximate** | `replay` | `eval-footage` offline: the hub runs a stand-in model and its own engine wiring | Not equal. Use it to screen models, never to rank settings |

## The engine tape

During every recording, `DualSessionRecorder` attaches an `EngineTapeRecorder` (`src/runtime/engine-tape.ts`)
to the pipeline's gesture engine. Gym sim-live does the same. The tape holds:

- **The engine's full state when recording starts.** The engine has usually been running for minutes by then,
  and a fresh engine wouldn't behave like it (a test proves this).
- **Every `update()` call's arguments:** hands with all landmarks, face, pose, timestamp, calibration,
  uxProfile, mirror, aspect, and the app's hit context.
  - Copied before the call, because the engine writes into the hands it's given.
  - Unrounded: NaN, ±Infinity, -0, undefined and typed arrays are kept.
  - Only the arguments that changed since the previous call are stored.
- **A hash of each call's output**, so a replay can prove it reproduced every output, not only what reaches
  the trace.
- **Calls that change the engine outside `update()`:** `reset()` (session switches, camera stop),
  `resetCategoryTransients()` (model switches) and `startNeutralCalibration()`.

Each trace row gets `engineTick`, the tape index of the update that made the row's controls. It is null for
frames published without an update. The engine-decided fields of a row are written by one function,
`serializeControlsToTraceFields` (`src/react/datasets/trace-row.ts`), which both the recorder and the replay use.

Files:
- The recording's tape: `engine_tape.jsonl.gz` in the clip folder. Run `as-recorded` points at it.
- A sim-live run's tape: `runs/<id>/engine_tape.jsonl.gz`.
- Compression: a two-minute session is a few MB gzipped.

## Checking it

```sh
node scripts/tape-replay.mjs check --clip <id> [--run as-recorded|sim-live-…] [--write]
```

This replays the tape through a fresh engine (state restored from the header) and rebuilds every trace row
from the replayed outputs:
- **EXACT:** every output hash matches and every row is byte-identical.
- **DIVERGED:** it names the first row and field that differ.

With `--write`, the verdict is stored as `runs/<run>/parity.json`.

**It runs by itself.** When a recording lands with its tape, and when a sim-live run is posted with one, the hub runs this check in the background. It writes `parity.json`, logs `tape_checked` to the clip's history, and shows the verdict on the clip page, the study page and the README:
- "Replays exactly like live: n of n trace rows byte-identical";
- "Replay doesn't match live", naming the first difference;
- "Couldn't replay this recording's engine tape".

The verdict says nothing about gold, so it shows before the labels lock. `POST /api/datasets/<id>/runs/<run>/parity[?wait=1]` re-checks, for example after an engine change.

**Measuring what the engine did.** `tape-replay.mjs probe` replays a stretch exactly (or with `--changes`) and prints one line per engine update: video time, pause since the previous update, hands, gesture, FSM state, raw pose, block reason, pinch ratio and palm facing. Use it before naming any cause (QA_STUDIES.md › Rules 10–11):

```sh
node scripts/tape-replay.mjs probe --clip <id> [--run sim-live-ref] --from-sec 80.6 --to-sec 80.8 \
  [--changes '[{"path":"calibrationOverrides.ignoreAllZeroVisibility","value":true}]'] [--json]
```

## Replaying a settings change

```sh
node scripts/tape-replay.mjs run --clip <id> --from <run> \
  --changes '[{"path":"calibrationOverrides.pinchThreshold","value":0.065}]' --post
```

This replays the same hand data with the change and stores a `tape-replay` run (fidelity `exact`), which the
hub grades like any run. It also reports how many engine outputs the change altered. **0 means the setting does
nothing on this clip**, so it can't win or lose there.

Recipe paths map onto the engine the way the live app maps them (`resolveStackRuntime` / `stackToUxProfile`):

| Recipe path | Engine argument |
| --- | --- |
| `calibrationOverrides.X` | `calibration.X` |
| `actionShapers.X` | `calibration.actionShapers.X` |
| `interactionConfig.X` | `uxProfile.X` |
| `actionBindings.A.enabled` | `uxProfile.enabledChannels.A` |
| `actionBindings.A.primitiveId` | `uxProfile.bindings.A` |

Refused, because they act before the engine and the tape holds what came out of them (they need sim-live):
- Models: `modelOverrides`, `modelParamOverrides`, `calibrationOverrides.modelParams`.
- What the models see: `calibrationOverrides.mirrorX`, `darkRoomBoost`, `edgeThreshold`, the grounding and VLM
  prompts, `requestedSignals`, `stageCalibration`, `customYamnetClasses`.
- Which subject's hands reach the engine: `operatorLockMode`, `maxSubjects`, `pinnedSubjectId`.
- `minCutoffHz`, `betaSpeed` and `kinematicFilter` on a recording with body pose: the engine reads them, but
  the pipeline also smooths pose with them before the engine. On hands-only recordings they replay exactly.

The list is `UPSTREAM_CALIBRATION` and `POSE_SMOOTHING_CALIBRATION` in `src/runtime/engine-tape.ts`. **When
the pipeline starts reading a new calibration key before the engine, add it there.**

A settings replay is also refused when any trace row wasn't made by the browser's engine. With the hub's camera
stream (`backend-stream`), the hub can compute gestures itself; those rows would keep their recorded controls
under any setting. Recordings and sim-live always run the browser engine.

## Exact isn't the same as live-like

A tape proves a replay reproduces **its own run**. For an old clip that run is a sim-live, and a sim-live can
differ from the live session: the browser drops frames when it's busy. So a sim-live reference is also compared
with the live trace, in 10 s blocks, from the two traces alone (no gold): a block is **like live** when the run
grabs when live grabbed at least 88% of the time and sees a hand about as often (within 0.2). Experiments judge
only the gold inside the like-live stretches and log which. A reference like live over less than 60% of the
session isn't used. Recordings made since tapes exist carry the live session's own tape and need none of this.

**Blocks aren't enough, so each gold window is checked too.** A block's agreement is measured over the frames
the run has, so a run can skip a whole pinch (1 engine update in a 1 s pinch where live had 40) and still pass.
A window is judged only if, from 0.5 s before it to its end, the reference never went more than 150 ms without
an engine update (about four video frames at 30 fps), or no longer than live itself did there
(`windowsWithFrames`). The plan logged before each experiment lists the windows left out and their longest
pause. When a clip has several usable sim-live runs, the reference is the one that can judge the most windows.

## Experiments use it

`study-experiment.mjs` judges settings and gesture remaps only with exact tape replays (QA_STUDIES.md §4): each
config's changes are the difference between the reference run's settings and the config's, replayed on the
reference tape, which is re-proven EXACT first. A config whose outputs equal the baseline's is NO_EFFECT; one
that needs anything before the engine is NEEDS_SIM_LIVE. The offline replay runs only on request, labelled
approximate, and never promotes.

## What "exact" covers, and what it can't

- **Same settings: identical to live**, and proven per recording.
- **Changed settings: identical to what the engine would have output for the same hand motion.** Two things
  can't be replayed:
  - **The person.** With different feedback, someone moves differently. No recording can know that.
  - **The app's scene.** The hit context (what's under the pointer) is the one recorded live. If a setting
    moves the pointer onto or off a grabbable object, the live app would have reported a different hover. The
    Gym's hover only affects pinch-grab, and pinch-grab never engaged in sky-navigation.
- **Different code: exact for that code.** `--root <checkout>` runs another checkout's engine on the same
  tape, for code candidates.
- **Model swaps: not exact from a recording.** The recording is compressed and keeps fewer frames than the
  model saw live (the 2026-12-02 clip: 3,643 video frames vs 6,101 live engine updates). Measure a model
  swap with sim-live, and compare it with sim-live of the current model on the same recording, not with the
  live run.
- **Recordings made before tapes (before 2026-12-03) have no tape.** Sim-live them once to make one. That
  run's tape becomes the clip's exact reference for settings experiments. The reference is the app on the
  recording, not the original session.

## Proof it works (2026-12-03, scratch copy of the vault, Studio built from the branch)

| Run | Recorded by | Rows | Result |
| --- | --- | --- | --- |
| `sim-live-tape` on the drag clip | Gym sim-live | 2,663 | **EXACT**: 2,663/2,663 rows byte-identical, 0 of 2,663 engine outputs differ |
| `sim-live-tape2`, same clip, while a Gym recording ran on the same engine | Gym sim-live | 3,526 | **EXACT**: 3,526/3,526 |
| A 36 s Gym recording (Rec Test, the clip as the source) | `DualSessionRecorder` | 1,128 | **EXACT**: 1,128/1,128 (rows before the video started were dropped, as live) |

On the same tape, `pinchThreshold` 0.065 changed 2,025 of 2,663 outputs and `minCutoffHz` 0.8 changed 2,362.
`deadzone` and `bimanualGraceMs` changed 0.

## What we learned (keep adding)

### 2026-12-03: building the tape

- **Sim-live isn't repeatable; a tape is.** Two sim-live runs of the same clip with the same settings gave 2,663
  vs 3,526 rows and 23% vs 28% time in pan. Browser timing decides which video frames the model sees. So
  experiments replay one tape; they never compare separate sim-live runs.
- **Production builds minify class names.** A browser tape's state said `ww` where Node says
  `SelectablePointerFilter2D`. State is restored by position (every engine object sits at the same field path
  in a fresh engine), never by class name. A test renames every class in a header to prove it.
- **The engine writes into its inputs.** `update()` fills `pinchDistances`, `wristRollDeg` and
  `fingerFlexionDeg` on the hands it's given, and overwrites `tremorHz`. The tape copies arguments before the
  call.
- **The engine is long-lived.** Recording doesn't reset it, so a tape that started from a fresh engine would
  not match. The tape starts with a snapshot of its state.
- **The app's hit context is replaced every frame, not mutated,** and it lags the engine by one frame (set in the
  frame subscriber). Recording it per call by value captures exactly what the engine read.
- **Chrome throttles a tab nobody is looking at.** Sim-live in a background automation tab crawled (600 rows in
  several minutes) and ran at full speed whenever the tab was active. Keep the sim-live tab in front.

### 2026-12-03: `tracker/gym/sky-navigation` (the drag clip)

Offline replay disagreed with live; sim-live agreed. Same recipe for all three runs:

| | Live | Sim-live | Offline replay |
| --- | --- | --- | --- |
| Time in pan (dragging) | 28% | 27% | **42%** |
| Gold windows where "took hold" matches live | | 51/57 | 45/57 |
| Pinch ratio, median | 0.45 | 0.46 | **0.15** |
| Share of frames under 0.25 (pinching) | 35% | 34% | **65%** |
| Palm centre vs sim-live, median distance | | | 0.004 |

- The offline replay finds the hand in the same place but measures the finger gap far smaller, so it sees
  pinches about twice as often. The cause is in how `eval-footage` builds the hand and wires the engine:
  - its own `buildProfileConfig` (forces `mirrorX:false`, telescope channel defaults);
  - no hit context;
  - the hub's Python MediaPipe in place of the browser's.

  It is not missing frames: sim-live used the same 30 fps recording and matched.
- Six of fifteen configs in the first drag experiment couldn't change anything. Each replayed to the
  baseline's exact trace:
  - `deadzone`: only fist-drag pan reads it.
  - `bimanualGraceMs`: only the two-hand skew guard reads it, capped at 75 ms, and the clip never has two
    hands up.
  - `grabThrow` / `close` channels: never active live.

  **Rule: before an experiment, check that each knob changes the tape replay at all** (`changedUpdates > 0`).
- The live recorder writes ~50 trace rows a second (one per engine update). The original video holds about
  30 frames a second (MediaRecorder drops frames).

### 2026-12-03: what "exact" may claim

- **The first version accepted every `calibrationOverrides` key except the mirror and model params.** Reading
  every place the pipeline uses calibration before the engine found 11 more (dark-room boost, operator lock,
  max subjects, pinned subject, prompts, edge threshold and others). A replay "changing" them would have reported
  the recorded outputs, or the engine reading a value nothing upstream honoured, as exact. They're refused now.
  **Rule: a setting is tape-replayable only if nothing before the engine reads it.**
- `minCutoffHz` and `betaSpeed` are read by the engine and by the pose smoothers before it. The drag clip has no
  body pose, so they replay exactly there (2,362 and 2,288 of 2,663 outputs changed).
- With the hub's camera stream, frames can carry the hub's own gesture controls and skip the browser engine.
  None of the proven recordings had such rows (0 of 2,663 / 3,526 / 1,128).

### 2026-12-03: the first real experiment, and a reference that wasn't live

- **The first exact experiment on the drag clip was void.** Its reference (`sim-live-ref`) was EXACT, 2,795/2,795
  rows, but the sim-live run itself starved after 100 s: 3.5, 1.8 and 0.8 rows/s, against ~28 before and ~50
  live. Seven left-hand pinches were missed only in sim-live; live took them. Exactness can't see this, so
  references are now compared with the live trace (above). The void result is noted in the study log.
- **A second sim-live, with nothing touching the page, also dropped frames** (8 and 6 rows/s for the first 20 s,
  9–18 for 70–120 s). Frame rate alone misjudges: slow blocks still agreed with live 89–98% of the time, and
  only 100–120 s fell below (75–83%). Grab agreement with live is the test; the rate is reported.
  Next: a frame-by-frame sim-live that never drops a frame.
- **Driving Chrome from a script can freeze the page.** A `Runtime.evaluate` that looped for 100 s timed out
  ("renderer may be frozen"), and the run starved around then. Wait with plain waits; never loop in the page.
- **Where the drag misses come from** (exact probe of the engine on the tape, every output hash matched):
  - Right hand near the face, 80–92 s, 10 pinches missed live and in sim-live alike: the engine updated on every
    frame, but its pinch ratio never went below 0.33 (taken pinches bottom out at 0.06–0.22; the entry threshold
    is 0.23 and can't exceed 0.30 whatever `pinchThreshold` is). Not a settings problem: perception or the ratio
    math for that hand pose. Next: draw the taped landmarks on those frames to tell which.
  - The left-hand misses after 100 s are mostly the starved sim-live (above).
- **Time halves confound conditions.** Picking on the first half and proving on the second assumes the halves
  are alike; in this clip the person switched hands and moved toward the face late, so almost every miss is in
  the second half. A clip whose misses have all been looked at is a development clip; proof needs new footage.


### 2026-12-04: the drag misses were a visibility bug, found by measuring and not by reading

- **Landmarks drawn on the missed frames** (80–92 s): the thumb and index tips touch in the image, just as on
  taken pinches. So perception is fine and the pinch math is at fault.
- **The first cause given was wrong.** From reading `computeFingerPinchRatio` it looked like the "finger
  pointing at the camera" rule (`isForeshortenedPoint`) misfired on curled back-of-hand pinches. Replaying the
  tape exactly and recomputing every input of that function per frame showed the rule fires on **none** of the
  misses.
- **The real cause: browser MediaPipe hands report visibility 0 on all 21 joints, on every frame**
  (`browser:mediapipe-hands`; its hand model doesn't fill visibility in). `isJointVisible()` reads 0 as
  "hidden", so for every browser hand:
  - the palm-facing 2D contact branch never runs;
  - the fingertip pads collapse to the tip points;
  - the ratio comes from monocular depth, which MediaPipe inflates by 0.5–0.76 hand widths when the back of a
    curled hand faces the camera. Ratios were 0.45–0.66 while the 2D pads touched (0.06–0.13).
- **The unit tests never saw it.** They build browser-MediaPipe hands without a `visibility` field, which counts
  as visible, so they test a 2D path that production never takes. **Rule: test fixtures should carry what the
  real rig emits.** The new tests use visibility 0 on every joint.
- **The fix is an engine setting, off by default: `calibrationOverrides.ignoreAllZeroVisibility`.** It treats a
  hand whose joints all say 0 as not reporting visibility. A rig that reports real per-joint visibility is
  unchanged.
  - **Where it's read:** only inside `engine.update()`. The hand builder upstream ignores it, and its baked chord
    `pinchDistances` don't change.
  - **What that buys:** it stays tape-replayable and can be promoted like any Gym default.
  - **Flag off is still exact:** `sim-live-ref` 2,795/2,795 and `sim-live-ref2` 2,206/2,206.
- **Rule: before naming a cause, measure which branch ran.** This is the second cause in this study stated from
  reading code. The first was "hand scale collapse", built from minima taken from different frames. An exact
  tape makes measuring cheap: replay it, recompute the function's inputs per frame, and print the branch.

### 2026-12-04: a like-live check that averaged over the gaps

- **The first experiment on the visibility setting said PROVEN_BETTER, but rested partly on windows the
  reference never really replayed.** `sim-live-ref2` passed the 10 s block check over 0–100 s, yet inside 18 of
  its 38 pinches there it paused the engine 257–991 ms. Example: one update in 80.64–81.48 s, where live had 42.
  - Four pinches the setting "failed" to rescue (79.08, 80.64, 96.28, 99.12) had one or two updates each, so the
    engine's pinch-confirm wait could never finish.
  - Three it "rescued" (82.00, 87.30, 88.34) rested on 1–3 updates.
  - Neither result is evidence. That run's verdict is superseded in the study log.
- **"No hand tracked" was wrong too.** At 83.08, 89.14 and 89.82 the reference had **no engine updates at all**,
  while live had 3–21 rows. An empty stretch in a sim-live trace means the sim-live starved, not that the camera
  lost the hand. **Rule: check the reference's frame density at a window before reading anything into it.**
- **Two sim-live runs of the same clip differ a lot in where they starve.** Over 0–100 s, `sim-live-ref` can judge
  31 of 38 pinches and `sim-live-ref2` only 20, though both pass the block check at the same coverage. So
  references are now chosen by the windows they can judge. The real fix is still a sim-live that never drops a
  frame.
- **PROVEN_BETTER can come from different targets in the two halves.** Here it was hold jitter in the first half
  and missed grabs in the second. The gate allows that: no guard got worse in either half, and some target
  improved in each. It isn't the same claim replicated, though, and the experiment summary now has to be read for
  which target won where. Don't change a gate after seeing its result; decide it before the next experiment.

### 2026-12-04: the second pinch bug, and what a false grab is

- **The visibility setting alone came out WORSE on the reference that can judge the most windows**
  (`sim-live-ref`, 81 of 119 windows):
  - second half: 6 fewer missed pinches;
  - drops went 2 → 4, on near-face pinches at 82.00 and 83.74 that it newly took;
  - false grabs went 1 → 3.
- **The drops** come from the ratio flipping between about 0.15 and about 0.54 from one frame to the next mid-pinch.
  On every high frame the "pointing at the camera" rule fired on its depth-gap branch alone (`dz > 0.82`), with
  the finger curled (straightness 1.10–1.25). Its other branch already requires a straight finger (> 1.55).
  - With visibility ignored, that rule is the only thing left that can read a curled pinch as open, so it
    shows up now.
  - Second setting, off by default: `pointingNeedsStraightFinger`.
  - On the like-live windows of this clip, the depth-gap branch fires on 3 of 1,099 aiming frames, and none of
    them has the fingertips close. So **this clip says nothing about what the rule protects** (pointing at the
    lens). The fresh-footage request asks for exactly that.
- **The false grabs weren't false.**
  - The two new ones started 30–50 ms before a labelled pinch (83.69 vs 83.74, 90.71 vs 90.74). On the
    original video the thumb and index touch by 83.70 and 90.68.
  - All four in the baseline were the same: 30–130 ms before a labelled pinch.
  - Labels are frame-accurate at best, and a person touching a frame before the labelled IN is still pinching.
  - The drag scorer (`+drag.2`) now counts a grab that starts in the last 0.3 s of an aim or rest window, and is
    held into the labelled grab after it, as that grab taken early (`earlyTakes`). This mirrors the 0.3 s grace
    at a window's start.
  - The change was made after seeing a result, so it's its own commit with a test, applies to every config
    including the baseline, and the experiment log says so.

### 2026-12-04: rehearsing the path fresh footage will take

The drag clip predates tapes, so the path a new recording takes had never run end to end. It was rehearsed on a scratch vault and hub with a real 36 s Gym recording, ingested twice as two takes for one footage request:
1. The tape check on landing: EXACT, 1,128 of 1,128 rows.
2. Stand-in gold.
3. A pre-registered experiment on those takes only.
4. A re-run, then a second experiment.
5. Promote into the scratch Gym defaults.

- **A Studio build from before the pinch settings replays exactly under the code that has them.** Both settings are off by default, so a recording made with today's Studio is a valid reference for replaying them on. The check on each take proves it again.
- **A footage request's counts would have kept both takes from ever becoming gold.** The request asked for 40 grabs across two takes. Each take inherits the counts, and the rubric then wants an exact count of every label kind (aim, rest, hold too), which no free-form take can meet. The drag clip had no counts, so it never hit this. Rule: counts only for exact per-recording scripts (QA_STUDIES.md › Rules 4).
- **Studio never linked a Gym recording to its footage request.** The rehearsal hid this, because the takes were ingested with the link set by hand. A real Rec Test would have filed the takes unlinked, and the pre-registered experiment would have found no footage. Fixed:
  - Rec Test now has a **For** menu, preset to the study's only active request.
  - A take recorded without it can be attached afterwards.
  - Rule: rehearse through the same entry point the person will use, or check that one separately.
- **Footage selection and fresh footage work as designed:**
  - The experiment judged only the request's takes, and its plan note listed them as fresh.
  - A re-run of the same spec kept them fresh.
  - A different experiment on them logged them as development footage.
- **Promoting writes code-backed settings into the stack, and the app passes them to the engine.** `resolveStackRuntime` spreads `calibrationOverrides` into the engine's calibration. A Studio built before the code still ignores them, though. Only a rebuild makes the promoted setting real, and the first recording's tape check proves it: it replays EXACT under the new code only if the live build read the setting.

