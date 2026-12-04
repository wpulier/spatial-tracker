# QA studies: answering questions with real footage

A **study** is one question an app wants answered about how the tracker behaves in it, answered with footage of real use. Examples from Telescope's `/motor`:

- `select-dismiss`: does a deliberate pinch select every time, and does nothing else fire?
- `two-hands-one-cursor`: with both hands up, which hand aims? The cursor flips between them.

A study holds the question, the approaches worth comparing, the footage that answers it, each recording's gold status, every experiment run on that footage, and what was learned. It has its own page that grows with each run, and it can ask a person for more footage. A project can have dozens of studies, and every project that uses the tracker gets its own tree.

The aim is to know which approach is best rather than guess. That only holds if the footage is labelled independently of the system being judged, and every result says which labels it stood on. The rules below enforce that even when nobody is watching the data.

> **Replays must equal live.** Every recording carries an engine tape: what the gesture engine was given,
> exactly. A tape replay reproduces the live trace byte for byte, and a settings change replays as the app
> would have behaved on the same hand data. Only exact runs rank settings. Offline model replays are a
> screen. See [REPLAY_FIDELITY.md](REPLAY_FIDELITY.md) for the fidelity of each run kind, how it's checked
> (`scripts/tape-replay.mjs check`) and what we learned.

Where things are:
- **This page:** the process, with its rules (§0).
- **[REPLAY_FIDELITY.md](REPLAY_FIDELITY.md):** how replays are made equal to live, and the dated record of what we learned.
- **[templates/qa/](templates/qa/):** studies and goal files, and the label-check brief.
- **[CAPTURE_PROTOCOL.md](CAPTURE_PROTOCOL.md):** clip status rules, plus the older goal-file runbook.
- **[FOOTAGE_EVAL_AND_INSIGHTS.md](FOOTAGE_EVAL_AND_INSIGHTS.md):** the older offline-replay playbook. Where they disagree with this page, this page wins.

---

## 0. The whole loop

The same six steps for any app (Telescope, hand-tremor) and for the Studio Gym. Each step has a check, and nothing downstream is worth running until it passes. **Every study page, recording page and labelling page shows them as a track at the top**, the same six names everywhere:
- green is done;
- blue is the person's turn, filled where they are;
- a dashed ring is an agent's turn;
- faint is waiting on an earlier step.

**The study page has two tabs.**
- **You**, the default: the goal, the issues in the person's words (their notes after recording), and the footage. Footage means what to record next, with Open Studio for a Gym request, and each recording's video, with Check labels when its labels wait on them. Nothing else.
- **System**: everything the agents work from, out of the person's way. That covers this loop, the measurements, requests, labels, results, every experiment, notes and the arena checklist. A link to any of its sections opens it.

In Studio, the **Studies** tab (it replaced Datasets) holds the Gym and each project, their studies, and each study's videos, with clips not filed in a study at the bottom. Clicking a study shows the same person's view: goal, issues, footage, where Record opens Studio on exactly that test (`/studio/?tab=gym&study=<ref>&request=<id>`: the study's stack or scenario, a live camera, For set to the request). Clicking a video opens the video workbench. Nothing is asked of the person up front. What felt wrong is asked after each recording, and the measurements are built from it. Videos with every run and the scoreboards live on each recording's page. The studies index lists the studies that need the person first. The data is `loop` in `record.json` (`service/datasets/studies.py` `loop_steps`).

| Step | What happens | Who | Where | Done when |
| --- | --- | --- | --- | --- |
| 1. Goal | What the study should find out, and what's wrong now in the person's words: their note after each recording ("what felt wrong"), which an agent may quote into the study's pain points. Nothing is asked up front | Person (after Stop) | After Stop; `POST .../context`, `.../feel` (quotes), `.../definition` (§11) | At least one thing that's wrong, in their words |
| 2. Win | Each pain point turned into measurements, in the scorer's plain words, locked before any result | Agent (the person can push back) | Study page, "How we'll know it's better" (§2½) | Locked, with nothing the person said still open |
| 3. Footage | Record real use, answering a footage request. The original video, the overlay, the live trace with its engine tape, and the full live settings are filed into the study. The tape is replayed against the trace when it lands | Person records, agent checks | Rec Test (the **For** menu links the request) or the app's Record control | The requested takes are in, each replaying exactly like live |
| 4. Labels | IN/OUT windows from the original video, trimmed to the usable footage | Agent drafts and checks, person confirms | `draft-gold.mjs`, `merge-reviews.py`, labelling page "Review drafts" (§2) | Every recording is gold |
| 5. Results | Exact replays of each config, judged by the confirmed win on fresh footage; read the readouts, diagnose, ask for more footage | Agent | `study-experiment.mjs` (§4, §10, §12) | A result judged by the current win |
| 6. Ship | The winning settings go into the single home of that surface's defaults: the app's defaults file, or the Gym scenario's saved defaults on the hub | Person decides, agent promotes | `study-experiment.mjs --promote-run` (§4, §13) | The app (or the Gym) runs with it |

A recording and the person's words about it cost a minute and can't be rebuilt later, so the recorder captures everything it can and asks for the rest straight away.

### Rules that keep results true

Every rule here was learned by getting it wrong once (dated in [REPLAY_FIDELITY.md](REPLAY_FIDELITY.md) › What we learned). Where code enforces a rule, it says so; the rest are on whoever runs the study.

**Before recording**

1. **Trim only the lead-in and lead-out** (§2, Trimming), never a gesture the person performed.
2. **Link each take to its footage request** (the **For** menu next to Rec Test). A pre-registered experiment finds its footage through that link.
3. **The recording must replay exactly.** When a recording or sim-live run lands, the hub replays its engine tape and compares every trace row with the one recorded. The clip page, the study page and the README show the verdict: EXACT, DIVERGED or couldn't replay. Never experiment on a recording that isn't EXACT. *Enforced: hub check, and experiments re-prove their reference.*
4. **Use `expectedCounts` only when each recording follows an exact script.** Once a request carries counts, every label kind on each recording linked to it must be counted exactly, so a free-form take can never pass. Free-form takes leave counts out; the gold check scans every aim and rest stretch for missed events instead.
5. **Ask for the negatives the change could break**, not only the positives. A pinch change needs pointing at the lens, near-touches and fists near the face.

**Before an experiment**

6. **Start from the person's words** (§2½): ask what the ideal interaction feels like and what's wrong now. The agent turns each pain point into measurements and locks them before any result; the person only pushes back if they're not what they meant. *Enforced: without locked measurements nothing promotes.*
7. **Write it all down before any result:**
   - the thesis: what should change, where, and why;
   - the configs;
   - the footage (`footage` in the spec);
   - the gate: the study's locked measurements.

   The runner logs the plan before it scores anything. After a result, don't change the spec, the gate or the scorer. If the scorer is wrong, fix it in its own commit with a test, apply it to every config including the baseline, and log that it changed after a result.
8. **Every knob must move the engine, and only inside it.** A setting that changes no output is NO_EFFECT. One read before the engine is NEEDS_SIM_LIVE. Give a new engine setting a test that it's tape-replayable. *Enforced.*
9. **A sim-live reference must behave like live, window by window.** *Enforced: block agreement plus no long engine pause in a judged window.*

**Before reading a result or naming a cause**

10. **Check the run had frames there.** An empty stretch in a sim-live trace means the run starved, not that the hand was lost. `tape-replay.mjs probe` prints the pause before every engine update.
11. **Measure which branch ran before naming a cause:** `node scripts/tape-replay.mjs probe --clip <id> --from-sec A --to-sec B [--changes ...]`. Twice in the drag study, a cause read from the code was wrong.
12. **Test fixtures must carry what the real rig emits.** For example, browser MediaPipe reports visibility 0 on every joint. A fixture without that tests a path production never takes.
13. **Footage you've looked at is development footage.** A clip any earlier experiment in the study used (one you studied, or built a fix on) can suggest but not prove: better on both halves of it is **BETTER_ON_SEEN_FOOTAGE** and never promotes. Proof is a pre-registered experiment on footage no earlier experiment used. *Enforced.*
14. **A result that turns out wrong gets withdrawn, never edited away.** Log a `withdrawal` event: the result stays in the log, the study page strikes it through with the reason, and promotion refuses it. *Enforced.*

**Before promoting**

15. **Show the person the result first.** A change backed by new code needs their explicit yes.
16. **Only PROVEN_BETTER counts:** fresh gold footage, judged by the study's confirmed win, a clean commit, and defaults unchanged since the experiment. *Enforced.*
17. **New code needs a rebuild before it does anything live.**
    - A setting that needs code the running app doesn't have does nothing until the app is rebuilt: Studio with `make studio-build`, an app by bumping its SDK.
    - The first recording after promoting proves it. Its tape replays EXACT only if the live build actually read the setting.
    - The study log keeps every promoted change with its old value, for rollback.

## 1. Layout

```
<vault>/projects/<projectId>/<surface>/            e.g. ~/.spatial-tracker/datasets/projects/telescope/motor/
  index.html                                       every study on this screen: question, footage status, latest insight
  <study>/
    study.json                                     question, success, approaches, label kinds, footage requests
    log.jsonl                                      append-only: footage added, requests, experiments, insights, notes
    index.html                                     the study page (rebuilt on every change and every view)
    README.md                                      brief for whoever works the study next, person or agent
    footage/<clip>/                                one recording
      raw.webm | raw.mp4 | raw.mov                 the original camera video: the only source of gold labels
      playback.mp4                                 the same footage re-encoded so it can be stepped frame by frame
      overlay.webm  live_trace.jsonl  session_meta.json   use data: what the system did and how it was set up
      screen.webm                                  what the person actually saw (the tab they looked at), when captured
      events.json                                  gold labels (IN/OUT windows)
      runs/<runId>/                                what the app did on this footage, graded against gold (below)
      audit/changelog.jsonl                        gold history: recorded, labels saved/locked, spot-checks, promotion, scores
      audit/labels_lock.json                       fingerprint of the labels a person confirmed
      clip.html                                    the recording's page
```

Apps link their tree into their own repo for convenience; Telescope's is `.local-data/tracker-footage -> <vault>/projects/telescope` (git-ignored). The files live in the vault, so a `git clean` in the app can't delete footage or labels.

Clips recorded before studies (in `untagged/`, `staging/`, `verified/`) keep working. `POST /api/studies/<p>/<s>/<study>/adopt {"clipId": "..."}` moves one into a study and leaves an alias at the old path, so links made before the move (QA ledger media, review pages) keep working; listings skip the alias. A study whose labels are frame by frame (`labels.mode: "frame_exact"`) sends its clips to the blind spot-check instead of the window labelling page.

## 2. A recording's path to gold

Every recording has a status, worked out from its files every time anything asks. It is never stored, so it can't go stale. `service/datasets/clip_status.py` (hub and pages) and `computeClipStatus` in `scripts/lib/vault-resolver.mjs` (scoring tools) implement the same rules, and `service/tests/test_studies.py` checks that they agree.

| Status | Meaning | How runs treat it |
| --- | --- | --- |
| **VALID** | Original video intact; labels confirmed by a person and unchanged since; mirror recorded; label rubric passed; promoted | Counts toward official verdicts |
| **INCOMPLETE** | Something is still missing; each missing piece comes with the next step | Scored as exploratory only, never promotable |
| **INVALID** | Trust is broken: the original video changed, the labels changed after a person confirmed them, or the labels were drafted from the system's own output | Excluded until redone |

Steps:

1. **Record.** From the app, with the study chosen (the Studio Gym picks the study itself: §13). The hub files the clip in `footage/` with the original video, overlay, live trace and metadata as separate files, logs `recorded`, and attaches the clip to the footage request it answers. Status: INCOMPLETE ("no labels yet").
2. **Draft labels from the original video.** A person on the labelling page (`/api/datasets/<clip>/label`), or an agent with `scripts/draft-gold.mjs` (below). Windows start unconfirmed, and `draftedFrom` says where they came from. The labelling page also asks how many of each action the person actually performed, which becomes `scriptedCounts`. That number comes from the script or request, not from the list being checked.
3. **A person confirms.** On the labelling page they press **Review drafts**. Each unchecked window loops exactly from its IN to its OUT, flashing over the video and outlined on the timeline, until they pass it (Y), then the next window starts. Progress survives a reload in the same browser. While it loops they can:
   - press space to pause, or ←/→ to step a frame;
   - press I or O to move IN or OUT to the playhead;
   - press a number to change the kind;
   - press X to mark the window "not there", or "unclear" in a contiguous study.

   Then they confirm with their name.

   A study can declare `labels.contiguous: true`. Every second then gets exactly one label, and each OUT is the next window's IN. Moving a boundary moves the neighbouring window too, a new window splits whatever it lands in, and Confirm waits until there are no gaps. Use an `unclear` kind for stretches nobody can call. Declared `labels.attributes` (e.g. `{"hand": ["left", "right"], "nearFace": "boolean"}`) get a control on every row. That locks the exact bytes of `events.json` (`audit/labels_lock.json`). Agents cannot confirm as a person: `agent`, `auto`, `ai` and bare agent names (`claude`, `codex`, `antigravity`, ...) are refused.

   **When the owner asks an agent to check the labels.** The agent checks every window against the original video and confirms as `agent:<name>`, with the events doc's `delegatedBy` naming the person who asked. That locks the labels like any confirmation, but it is never a person's: the clip status carries `goldBy: "agent"`, pages say **Gold (checked by AI)**, and every experiment logged on it records `goldBy` (§4). An `agent:` confirmation without `delegatedBy` doesn't count. Replace it with a person's confirmation whenever one is available.
4. **Mirror.** Recordings carry the mirror the live session used. Imported footage needs `POST /api/datasets/<clip>/meta {"evalDefaults": {"mirror": 0|1}}`, and only from someone who knows.
5. **Promote.** The labelling page offers **Promote to gold** once that is all that's left (or `POST /api/datasets/<clip>/promote`). It runs the label rubric, says what failed if anything did, and marks the clip verified. Study clips never move; only their recorded stage changes. Status: VALID.

What breaks trust: editing `events.json` (or `timeline.json`) behind the hub's back turns the clip INVALID until a person confirms again. Saving edits to locked labels through the hub drops the lock (the labelling page asks twice), and the clip goes back to INCOMPLETE. Re-confirming identical labels keeps the same bytes and fingerprint, so earlier results stay current.

### Checking labels: the AI checks, the person confirms

**The default.** An agent checks the draft frame by frame and saves it unconfirmed, with its verdict on every window (`agentCheck`, shown under "drafted by" in the windows table). The person then confirms on the labelling page: **Review drafts** loops each window, showing the label's note and the AI's check beside it. Their confirmation locks the labels as gold from a person (`goldBy: "person"`).

**Delegation (the exception).** Only when the owner explicitly asks for a specific clip may the agent confirm it itself (`--confirm --by agent:<name> --delegated-by "<person>"`). The gold then reads **Gold (checked by AI)**. Delegation is per clip: asking for one recording doesn't cover the next.

**The check.** Use independent reviewers, each on an adjacent time range:
- Split the clip into 2–4 parts.
- Give each part to a separate reviewer with [templates/qa/label-check-brief.md](templates/qa/label-check-brief.md). Fill in the paths, the range and the study's own label definitions.
- Reviewers see only the original video and the draft.
- Each checks every grab and hold edge frame by frame, using real frame times. Recordings are variable frame rate, so a sheet sampled at a fixed fps can land between frames.
- Each samples every window's kind and scans every aim and rest stretch for missed events.

```bash
.venv-tracker/bin/python3 scripts/gold/frame-sheet.py <clip>/playback.mp4 10.7 11.0 sheet.jpg --crop 440,140,400,340 --tile 210
python3 scripts/gold/merge-reviews.py <clip>/events.json merged.json --parts p1 p2 p3 --require grab:hand,hold:hand --source raw.webm \
  [--usable 2.4,118.9] --by agent:<name>          # unconfirmed: the person confirms on the labelling page
# only with the owner's explicit delegation for this clip: add --confirm --delegated-by "<the person who asked>"
curl -s -X POST localhost:8770/api/datasets/<clip>/events -H 'content-type: application/json' -d @merged.json
# the person: open the labelling page, Review drafts, Confirm all & lock, then Promote to gold
```

`merge-reviews.py` refuses to write anything unless:
- every part is contiguous over its range;
- the parts meet exactly;
- every kind is known;
- every required attribute is present.

Each window keeps its reviewer's verdict as `agentCheck`.

### Trimming the start and end

**What gets trimmed.** The first and last seconds of a recording are rarely the study's footage: the person is reaching for Record, getting into place, or reaching for Stop. Mark the **usable footage**, and only that part is labelled and judged.

**Nothing is cut.** The original video, the trace and the engine tape stay whole, so replays stay exact. The range is stored with the labels as `"usable": {"startSec", "endSec"}` in `events.json` and locked with them.

**Setting it:**
- **Labelling page:** **Usable from here** / **to here**, or the keys `[` and `]`, at the playhead. **Whole video** clears it. Outside the range is shaded on the timeline, windows are clipped to it, and a contiguous study needs a label for every second inside it.
- **Agents:**
  - `draft-gold.mjs save --usable 2.4,118.9`;
  - `merge-reviews.py --usable ...` (the reviewers' ranges must cover exactly that span);
  - the reviewer brief says which span to check.

**What it changes downstream:**
- The rubric fails a range that isn't one, or a window outside it.
- Every scorer judges only the trace rows inside it (`scripts/lib/usable.mjs`), so the hub, the runner and `score-clip` agree.
- An experiment's second half ends where the range does.

Frame-exact studies (`timeline.json`, the spot-check) can't be trimmed yet: the range lives only in `events.json`.

**The rule:**
- Trim only the lead-in and lead-out, from the original video, and say why in the labels' notes.
- Leave about a second before the first gesture and after the last.
- Never trim to drop a gesture the person performed, however badly it went. That's exactly the footage a study needs.

### Drafting a benchmark (agents)

An agent drafts; a person approves. `scripts/draft-gold.mjs` works from any repo through the hub and only ever looks at the original footage:

```bash
node scripts/draft-gold.mjs brief  --clip <id>                          # what the footage is for; exits 2 if the goal or the person's notes are missing
node scripts/draft-gold.mjs sheet  --clip <id> --fps 2 --out sheet.jpg   # contact sheet, each tile stamped with its time
node scripts/draft-gold.mjs sheet  --clip <id> --from 6 --to 9 --fps 10 --out zoom.jpg
node scripts/draft-gold.mjs save   --clip <id> --windows draft.json --by <agent>   # [{kind, startSec, endSec, note?}], saved unconfirmed
node scripts/draft-gold.mjs strips --clip <id> --out strips/            # per window: frames around IN (top) and OUT (bottom), boundary outlined
node scripts/draft-gold.mjs check  --clip <id> --window 2 --ok --note "IN on first finger contact" --by <agent>
node scripts/draft-gold.mjs check  --clip <id> --window 3 --start 7.42 --unsure --note "OUT ambiguous: hand leaves frame" --by <agent>
```

Don't draft until `brief` passes: a benchmark drafted against a guessed goal measures the wrong thing. The labelling page shows who drafted each window and the agent's own check, next to the window.

### The blind gold pass

Labels must not be shaped by what the system did:

- The labelling page plays only the original footage. It never loads the overlay, the live trace or any score.
- Until a clip's labels are locked, its page, its study page, the README and the embedded JSON hide that clip's experiment numbers and scores. They show only how many results exist. A run's verdict, summary and thesis result stay hidden until every clip in that run is locked.
- While labelling a clip, an agent must not open its overlay, trace, scores or experiment results. The README for every study repeats this.

## 2½. What counts as a win

Before any experiment, a study says what "better" means. If it doesn't, a result can be read whichever way suits, and a promotion can't be checked.

**The person's own words are the input, and they're never asked up front.** After each recording the person is asked what felt wrong. Those notes are what's wrong now. An agent quotes them word for word into the study's pain points (`study.json` `feel`, with `saidBy` and a `source` for each), optionally with how much each bothers them, or an ideal if the person volunteers one. Nobody writes them for the person, and a person is never asked to confirm measurements.

**The agent turns those words into measurements** (`study.json` `win`), written in the scorer's own plain words:
- Each target cites the pain point it answers (`"pain": "p2"`) or the study's question (`"from": "question"`).
- The study page shows them as the person reads them: "You said: '…'", then what is measured for it.
- A pain point nothing measures shows "Nothing measured for this yet", which is a gap to fill: a scorer metric, or a footage request.

```json
"win": {
  "targets": [{"metric": "missedGrabs", "minGain": 1}, {"metric": "drops", "minGain": 1}],
  "guards":  [{"metric": "falseGrabs", "margin": 0}, {"metric": "medianTakeHoldMs", "margin": 60}],
  "why": "The goal says every pinch takes hold and nothing drops mid-drag."
}
```

- **Targets must get better**, each by at least its amount: `minGain` is absolute, `minGainPct` is a percent of the current defaults' value (with an optional `minGainFloor`). One target improving is enough. Every target is also guarded: it may not get worse.
- **Guards must not get worse** beyond their allowance (`margin` absolute, `marginPct` percent; 0 means no worse at all). A guard (or target) can also carry an absolute `limit`, for example "phantom selects stay at 0". If the defaults are within it, the change must stay within it too. That's how an app goal file's absolute targets carry over.
- **Measurements and their meaning** come from the scorer's catalog, `scripts/lib/scorers/metrics/<scorer>.json`. Each entry has a plain label, what it means, which way is better and suggested amounts. Every scorer has one. Anything not listed is measured and reported, but not judged.
- **How it's judged** is fixed and printed under every win on the study page:
  - exact replays only;
  - the judged footage is split into two halves by labelled events, and the change must win both, on fresh footage;
  - the halves may be won on different targets;
  - a half with nothing to improve on a target can't be won on it;
  - percentages are of the defaults on that half.

  The scorer's own facts are listed too, for example that drag pools both hands and near-face pinches unless a target names a condition.

**The lifecycle:**
1. **The person describes the ideal and what's wrong now:** `POST /api/studies/<p>/<s>/<study>/feel {"ideal", "pains": [{"text", "bothers"}], "by"}`, or the Goal form on the study page.
2. **An agent drafts or redrafts the measurements:** `POST .../win {"targets": [...], "guards": [...], "why", "by": "agent:<name>"}`. The hub checks every metric against the catalog and every cited pain point against `feel`, fills in suggested amounts, writes the plain sentence itself, and logs `win_drafted`.
3. **The agent locks them before any result:** `POST .../win/lock {"by": "agent:<name>", "sha"}` (or `/win/confirm`; a person may lock too). Locking is refused unless:
   - the person has given pain points;
   - every target cites one, or the question;
   - nothing the person said about the measurements is still open.
4. **The person can push back at any time** with **Not what you meant? Tell the agent** on the study page (`POST .../win/feedback {"text", "by"}`). That unlocks the measurements until a redraft answers it.
5. **Experiments read them from the hub.** The plan note quotes them, and each result logs `winSha` and `winConfirmed` (locked).
6. **What stops a promotion:**
   - A changed target, guard or amount needs locking again. Rewording alone doesn't.
   - A result judged without locked measurements is exploratory.
   - One judged under different measurements than the current ones doesn't promote: re-run it.

The arena check requires both "The person said what it should feel like and what's wrong now" and "Their words are turned into measurements, locked before any result".

**Writing a good one:**
- Take the targets from the study's question and success line, in the person's words.
- Take the guards from everything the person would hate to get worse: false triggers, latency, stability.
- Keep amounts above the noise: one event for counts, about 15% for continuous measures.
- If the question names a condition ("near my face", "either hand"), say whether a pooled improvement is enough. A per-condition target needs a scorer metric for it.
- Template: [templates/qa/win.example.json](templates/qa/win.example.json).

**Not possible yet:**
- **Per-condition targets.** Drag reports per hand and near the face, but judges pooled numbers.
- **Metrics a scorer doesn't report.** For example, telescope's goal file checks `softPalmRejectionRate`, which the gesture-events scorer doesn't report.
- **Existing app studies, telescope's included, have no win drafted yet.** Until one is confirmed, their results are exploratory.

## 2¾. Where we started, where we ended up

A study exists to get from a starting point to a measurably better one. The study keeps both ends and everything in between, so the answer at the end is a before-and-after on the same footage, not a memory.

- **The start** (`study.json` `start`) is written once, when the first recording lands (or on first view for an older study). It holds the settings and gestures that recording ran with: its saved defaults (`savedRecipe`) for a Gym recording, else its live settings, plus a fingerprint. It's never rewritten, and it's the rollback point.
- **Every promotion is logged with each setting's old and new value** (`promoted` events). The journey (`record.json` `journey`) is the start plus those changes: what changed, when, from which run, and how now differs from the start. It shows in the System tab under "Where we started, where we are".
- **The end check:** an experiment with `"vsStart": true` also replays the start's settings ("Where we started") on the same tapes. Run it on the first recordings made after a promotion, and the result is the before-and-after on footage the change never saw.

**To the end of a study:**
1. The start is recorded.
2. Issues are in the person's words.
3. Fresh footage is recorded for a request.
4. The measurements are locked.
5. A result is judged by them on fresh footage.
6. The person says yes, and the change is promoted (the journey shows it).
7. A live recording on the new defaults replays EXACT, proving the live build applies them.
8. A `vsStart` experiment on that recording gives where we started against where we ended up.

## 3. Runs: what the app did, graded against gold

Gold says what *should* have happened. A **run** says what the app actually did on the same footage. The two stay apart: gold never reads a run, and runs are only scored once a person has locked the gold labels.

```
footage/<clip>/runs/<runId>/
  run.json     kind, config (models, settings, bindings), approach, experiment, commits
  trace.jsonl  the run's trace
  overlay.*    optional overlay or sim recording
  score.json   the study scorer's result against gold: composite, grade, metrics, lanes and rows
               for the review page, and the labels fingerprint it was scored against
```

| Kind | Where it comes from |
| --- | --- |
| `as-recorded` | The live session that produced the footage. Created at ingest from `live_trace.jsonl` + `overlay.*` (the files stay put). Footage recorded outside the app has none. |
| `replay` | Offline full-stack replay of the footage (`eval-footage --study <ref> --baseline`, experiments) |
| `sim-live` | The app itself driven on the footage in a browser, "as if live" |

- **Grades.** `A ≥ 90 · B ≥ 80 · C ≥ 70 · D ≥ 60 · F` on the scorer's composite. A grade is a headline ("As recorded: 40 · F" vs. "Best: B"). Promotion verdicts still come from the goal gate.
- **When scoring happens.** When a person locks or promotes a clip's labels, the hub scores every run on it in the background. Runs added later are scored as they arrive (`POST /api/datasets/<clip>/runs/score` rescores on demand). Scores against labels that changed since read **superseded**.
- **Scorers.** A study names its scorer in `study.json` (`scorer`, default `gesture-events`; see `scripts/lib/scorers/`). Each scorer exports `score()`, `pool()` (pooled metrics the goal gate can judge) and `toWorkstation()` (lanes, ticks and rows for the review page), so studies that aren't about gestures get their own measures.
- **The review page.** Study and clip pages are the review workstation (`scripts/lib/review-workstation.html`, shared with consumer runners like telescope's `sim-suite`). It shows the original footage synced with each run's recording, gold vs. each run's lanes, the IN/OUT Gantt chart, the IN/OUT table and the leaderboard. A clip whose labels aren't locked shows only its original footage.
- **Baselines for footage without a run.** `node scripts/eval-footage.mjs --study <p/s/study> --baseline [--goal <app goal.json> | --recipe <defaults.json>]` extracts frames where needed (never drafting model labels), replays each clip with the project's current defaults and stores run `replay-defaults`. It works before the footage is labelled; the run is graded when gold locks.
- **What replay asks the hub for** follows the project: `replay.tasks` in the goal file if set, otherwise hands plus every category the recipe names a model for (`scripts/lib/infer-spec.mjs`). Pose, browser models and the app's real timing need `sim-live`.
- **Timebase.** The recorder puts its trace on the original video's clock (0 = the recorder's first encoded frame, `videoStartOffsetMs` in the metadata). The tests hold playback duration to within 150 ms of the trace's end.

### Sim-live: driving footage through the app as if live

Offline replay runs the tracker's gesture engine on hub models, which is fast and good for sweeps. It can't run browser models or pose, or reproduce the app's own timing and responses (telescope's sky). For those, the app drives the footage through itself and stores the result as a `sim-live` run. Each app declares how in its goal file:

```json
"simLive": {
  "command": ["node", "scripts/sim-footage.mjs", "--dataset", "{clipId}", "--recipe", "{recipePath}",
              "--study-run", "{clipId}", "--run-id", "{runId}", "--no-review"]
}
```

`scripts/lib/sim-live.mjs` fills `{clipId}`, `{recipePath}`, `{runId}` and `{study}`, and runs it from the app repo without a shell. Experiments hand their top configs to it. To make a new app sim-live capable:

1. Accept a clip from the hub in the app (telescope: `/motor?simDataset=<clip>` calls `tracker.loadVideoUrl(...)` on `/api/datasets/<clip>/files/playback.mp4`), so the footage runs through the same pipeline as the camera.
2. Tap the trace (the same row fields the recorder writes) and record the screen.
3. Post the result with `POST /api/datasets/<clip>/runs` (multipart `run`, `trace`, `overlay`). Telescope's `sim-footage.mjs --study-run` is the reference implementation.

### Study readiness and the arena check

| State | Means | Next |
| --- | --- | --- |
| Needs a goal | Nobody has said what the study should find out (a study a recording created starts like this) | Ask the person; `POST .../definition {"question", "success"}` |
| Empty | No footage | Record into it, or add footage recorded outside the app |
| Needs gold | Footage, but no VALID clip | Labelling page (spot-check for frame-exact studies) |
| Needs a baseline | Gold clips, but no scored run | `--baseline`, or a sim-live run |
| Ready for QA | At least one gold clip with a scored run | Experiments |

Readiness says what to do next. The arena check says whether the study is worth experimenting on at all. Required: the goal is stated, there is footage, at least one recording is gold, something has been graded against it. Recommended: what good looks like is stated, every recording has the person's notes, and the gold covers each label kind plus a stretch where nothing should happen. Every unchecked item names its next step, on the study page, in the README and in `record.json` (`arena`, `readiness.arenaReady`, `readiness.missing`). `study-experiment.mjs` refuses to run on a study with no goal, and promotion refuses unless the arena is ready (`--force` records that it was forced).

`/api/studies` returns it per study with the best grade, the as-recorded grade and a chip per clip (RAW · LABELLING · GOLD · INVALID). The study page shows a leaderboard of runs across its gold clips (mean and floor composite).

### Clips with nothing in them

Negative controls (an empty room, a bystander only, someone scratching their face) are gold too: on the labelling page a person confirms **Nothing happens in this clip**, which saves `windows: []`, `confirmedNoEvents: true`, their name and all-zero counts. Agents can't make that call.

## 4. Experiments

An experiment tries several configs of the app on the study's **gold** footage and records each as a run, so every number is graded against gold by the same scorer. It's declared once and kept in the study (`experiments/<id>.json`):

```json
{
  "id": "select-gesture",
  "hypothesis": "selectMisses",
  "mode": "one-at-a-time",
  "topK": 3,
  "axes": {
    "models":   { "hands": ["backend:mediapipe-hands", "backend:apple-vision-hands"] },
    "settings": { "calibrationOverrides.pinchThreshold": [0.045, 0.055, 0.065] },
    "bindings": { "select": ["depth-poke", "pinch-down"] }
  }
}
```

- **What can vary.** `models` (swap a model per category), `settings` (any recipe path), and `bindings` (which gesture triggers an action). `one-at-a-time` changes one thing from the defaults per config; `grid` tries every combination (capped by `maxConfigs`, default 40). Stacking a new model or adding a new gesture is a code change: test it as a candidate (`eval-footage --candidate-src`) or on a branch with sim-live.
- **Run it.**

  ```bash
  node scripts/study-experiment.mjs --study telescope/motor/select-dismiss --experiment select-gesture \
    --goal ../telescope/qa/motor.goal.json [--sim-live --top-k 3]
  ```

  **Settings and gesture remaps are judged exactly** (the default, `"engine": "tape"`; [REPLAY_FIDELITY.md](REPLAY_FIDELITY.md)):
  1. Each gold clip needs an exact reference: a run with an engine tape that reproduces its trace byte for byte (the recording's own, else a sim-live run; old clips need one sim-live). It's checked every time, and the experiment stops if it isn't exact. A sim-live reference must also behave like live: only gold in its like-live stretches counts, and only windows it ran the engine through without a long pause (REPLAY_FIDELITY.md › Exact isn't the same as live-like).
  2. The study's plan is logged before any result: the configs, the two halves, the gate.
  3. Every config is the reference tape replayed with that config's settings, posted as run `exp-<experiment>-<config>` (fidelity `exact`). A config that changes no engine output is **NO_EFFECT** and isn't ranked. One that changes something a tape can't replay (models, mirror, preprocessing, which subject's hands reach the engine) is **NEEDS_SIM_LIVE**.
  4. The gold windows are split at the boundary that puts half the grabs on each side. Configs are picked on the first half and must pass the same gate on the second, which they weren't picked on: **PROVEN_BETTER** only then, and only on fresh footage (**BETTER_FIRST_HALF_ONLY** if only the first half; **BETTER_ON_SEEN_FOOTAGE** on footage an earlier experiment used).
  5. The best single change per setting is also tried combined, since new defaults usually need more than one.

  The gate is the study's confirmed win (§2½). Without one, the goal file's or the scorer's `defaultGate` still judges, but every result is exploratory and none promotes. The drag scorer's default: better is fewer missed grabs (at least one) or less hold jitter (at least 15%), and none of missed grabs, drops, false grabs, unintended closes, hold jitter, hold spread or time to take hold gets worse beyond its margin. A grab that starts in the last 0.3 s before a labelled grab and is held into it counts as that grab taken early (`earlyTakes`), not a false grab: fingers often touch a frame or two before the labelled IN (drag scorer `+drag.2`, 2026-12-04).

  **Which footage.** `"footage": {"requests": ["r2"]}` (the recordings made for those footage requests) or `{"clips": [...]}`. Without it, every gold clip in the study. A named clip that isn't gold yet stops the experiment. The plan note lists each clip as fresh or as already used by an earlier experiment. Footage any earlier experiment used is development footage, so a config better on both halves of it is **BETTER_ON_SEEN_FOOTAGE** and isn't promotable (Rules 13). A re-run of the same spec (same fingerprint, `specSha`) doesn't count as an earlier use; a changed spec does.

  **A pre-registered test** names one comparison and the fresh footage made for it, written before that footage is recorded:

  ```json
  {"id": "drag-pinch-confirm", "hypothesis": "<the thesis>", "mode": "grid", "maxConfigs": 1,
   "footage": {"requests": ["r3"]},
   "axes": {"settings": {"calibrationOverrides.ignoreAllZeroVisibility": [true], "calibrationOverrides.pointingNeedsStraightFinger": [true]}}}
  ```

  **Withdrawing a result.** If a logged result turns out wrong (its reference starved, its labels were wrong), withdraw it. Never edit `log.jsonl`. The result stays, marked; the study page strikes it through with the reason; promotion refuses it:

  ```bash
  curl -s -X POST localhost:8770/api/studies/<p>/<s>/<study>/log -H 'content-type: application/json' \
    -d '{"event": "withdrawal", "experimentId": "<id>", "from": "<ISO>", "to": "<ISO>", "reason": "...", "by": "<name>"}'
  ```

  `"engine": "replay"` still runs the offline replay (a model swap needs the hub once per model). It's approximate: its results are labelled so and never promotable. Each config is logged to the study with its runs, verdict, fidelity, who checked the gold, and per-clip numbers, and the study page shows them.
- **Verdicts.** Configs that run on the same clips go through the goal gate (`compareCandidateAgainstBaseline`), with the experiment's `hypothesis` as the metric to improve. A change is only promotable if the goal declares it in `tunables` (models and bindings included, e.g. `"modelOverrides.hands"`, `"actionBindings.select.primitiveId"`).
- **Gesture A/B/C is judged on matching footage.** Footage of a push can't judge a pinch, so a binding variant's misses and latency count only on clips where that gesture was **performed** (`manifest.performed`, recorded with the footage or set on "Add footage"; otherwise the binding the app ran when it was recorded). Phantoms are counted on the clips with no deliberate action of that kind, the same for every variant. Variants are compared on pooled rates (miss rate, median latency, phantoms per minute): BETTER only if one is lower and neither is higher. To test a new gesture, first ask for footage of it (a footage request per variant).
- **Live confirmation.** `--sim-live` (or `"engine": "sim-live"`) drives the baseline and the top K configs through the app itself with the goal file's `simLive` command and stores those as `sim-<experiment>-<config>` runs. Only those keep their screen recordings.
- **Promote the winner.**

  ```bash
  node scripts/study-experiment.mjs --study <ref> --promote-run <runId> --goal <app goal.json>
  ```

  Refuses unless the run's logged verdict is promotable (`--force` overrides). It writes only the changed settings into the app's defaults file (the goal's `baselineRecipe`), syncs the hub's stored project (`PATCH /api/projects/<id>`) so it stops serving the old settings, logs a note to the study and prints the diff to commit in the app repo.

Older tools still log runs as experiments too: `eval-footage --goal <goal> --study <ref> [--candidate …]` and telescope's `sim-suite --goal … --study <ref>`. Anything else can `POST /api/studies/<p>/<s>/<study>/log {"event": "experiment", ...}` (fields: `experimentId`, `approach`, `change`, `candidate`, `thesis`, `verdict`, `promotable`, `summary`, `hypothesis`, `goal`, `reproducibility`, `scorerVersion`, `tool`, `commits`, `reportPath`, `by`, `clips: [{id, runId, status, labelsSha256, metrics, baselineMetrics}]`). Per clip, the study page shows each result as official (gold then and now), exploratory, superseded (labels changed), not comparable (scored before labels existed), hidden (labels not locked) or INVALID.

## 5. Footage requests and insights

- **Ask for footage** when the study can't answer its question with what it has (no real dismisses, no two-hand moments, only one lighting setup...): `POST /api/studies/<p>/<s>/<study>/requests {"ask": "30 s: both hands up, right hand aims, left idle; swap halfway", "why": "...", "expectedCounts": {"aim_right": 1, "aim_left": 1}, "by": "<name>"}`. The request shows on the study page and next to Record in the app. A recording made for it is linked to it, and the request reads `open`, then `recorded`, then `gold`. `.../requests/<id>/close` retires it.
  **Linking a take to its request.**
  - **Studio Gym:** pick the request in the **For** menu next to Rec Test. It's preset to the study's only request that isn't closed, and it stays on that request for the next take.
  - **Apps:** pass `studyRequest: "<id>"` in the recorder's meta.
  - **A take recorded without it:** `POST .../requests/<id>/attach {"clipId": "<clip>"}`.

  An experiment that names `footage.requests` runs only on linked takes. After recording, check the study page's request row lists them. A request stays recordable (`activeRequests`) until it's closed, because one request can ask for several takes.

  `expectedCounts` applies to each recording linked to the request, and the label rubric then needs an exact count of every label kind on it. Use it only when each recording follows an exact script. For free-form takes ("about 20 pinches, mixed"), leave it out and put the rough numbers in `ask` (Rules 4).
- **Write insights** once experiments on gold footage say something: `POST .../log {"event": "insight", "text": "...", "approach": "<id>", "evidence": ["<experiment at>"], "by": "<name>"}`. Insights head the study page and the screen's index.
- **Notes** (`{"event": "note", "text": ...}`) record anything else worth keeping in the log.

## 6. Picking up a study (for agents)

1. Read the study's `README.md`. It is rebuilt on every change and lists each clip's blockers with the next step for each.
2. Check the live status: `node scripts/eval-footage.mjs --clip-status --study <p>/<s>/<study>` or `GET /api/studies/<p>/<s>/<study>/record.json`.
3. No gold footage yet? Get it there: draft windows from the original video, and ask the person to confirm them on the labelling page. If the footage can't answer the question, add a footage request and tell the person what to record.
4. Check that each clip replays exactly like live (the clip page says so; otherwise run `tape-replay.mjs check --clip <id> --write`).
5. With gold footage, run each approach as an experiment, written down before any result (§0 › Rules 7), and write the insight. Report results on INCOMPLETE clips as exploratory every time, and results on development footage as suggestive.

## 7. Recording into a study from an app

Any app that uses the tracker records with `useSessionRecorder` from `@spatial-tracker/sdk/capture`. Add the study to the metadata:

```ts
buildMeta: () => ({
  origin: "app-capture",
  schemaId: "hand-4state-v1",
  projectId: "telescope",
  surface: "motor",
  study: "two-hands-one-cursor",        // created on first recording if it doesn't exist
  studyRequest: "r1",                   // optional: the footage request this answers
  app: { name: "telescope", commit, dirty, sdk },
  recipe: projectDefaults,
}),
```

Pass `captureScreen: true` to also record the screen the person sees (the browser asks once per recording; they pick the app's tab). It's stored as `screen.*`, hidden during the blind labelling pass like the overlay, and shown as the as-recorded run's video afterwards. For apps whose overlay isn't what the person looks at (Telescope's sky, hand-tremor's guided panel), this is the only record of the actual experience.

`fetchStudies(serviceUrl, { projectId, surface })` lists a screen's studies with their open footage requests, and `createStudy(serviceUrl, spec)` creates one. `studyPageUrl` and `clipPageUrl` link to the pages.

## 8. Hub API

| Method and path | What it does |
| --- | --- |
| `GET /api/studies[?projectId=&surface=]` | Studies with footage counts by status, open requests, latest insight |
| `GET /api/studies/<p>/<s>/` | The screen's index page |
| `GET /api/studies/<p>/<s>/<study>/` | The study page (rebuilt from the files on every view) |
| `GET /api/studies/<p>/<s>/<study>/README.md` | The agent brief |
| `GET /api/studies/<p>/<s>/<study>/record.json` | Everything the page shows, as JSON (same blind rules) |
| `GET /api/studies/<p>/<s>/<study>/footage/<clip>/` | The recording's page; other files in the study folder are served as-is |
| `POST /api/studies` | Create a study (`projectId`, `surface`, `id`, `question`, optional `title`, `success`, `approaches`, `labels: {kinds, howTo}`, `requests`) |
| `POST /api/studies/<p>/<s>/<study>/requests` | Ask for footage |
| `POST /api/studies/<p>/<s>/<study>/requests/<id>/close` | Retire a request |
| `POST /api/studies/<p>/<s>/<study>/log` | Log an `experiment`, `insight` or `note` |
| `POST /api/studies/<p>/<s>/<study>/adopt` | Move an existing vault clip into the study |
| `POST /api/studies/<p>/<s>/<study>/definition` | Update what the study is (title, question, success, scorer, replay, labels, approaches) and append missing notes; footage, requests and log stay. `qa-studies.mjs` calls it for studies that already exist. |
| `GET /api/studies/<p>/<s>/<study>/defaults` | Gym studies: the scenario's current saved defaults (recipe sections) and their fingerprint |
| `POST /api/studies/<p>/<s>/<study>/promote` | Gym studies: put a winning run's settings into the scenario's saved defaults (`{runId, force?, by?}`; §13) |
| `GET /api/datasets/<clip>/label` | The labelling page (original video only, plus the study's goal and the person's notes; frame-exact studies go to the spot-check) |
| `GET/POST /api/datasets/<clip>/context` | The person's words about a recording (`goal`, `feelsWrong`, `expected`, `by`); missing fields say what to ask (§11) |
| `GET /api/datasets/<clip>/sheet?from=&to=&fps=&cols=` | JPEG contact sheet from the original video, each tile stamped with its time; `?window=<n>&pad=&fps=` gives the IN/OUT strip of drafted window n |
| `GET /api/datasets/<clip>/runs` | Runs on a clip; scores only once its labels are locked |
| `POST /api/datasets/<clip>/runs[?wait=1]` | Store a run: JSON `{runId, kind, config, approach?, experimentId?, commits?, trace: [rows]}`, or multipart `run` + `trace` + `overlay`. Paths are never accepted. |
| `POST /api/datasets/<clip>/runs/score[?wait=1]` | Rescore every run against the current gold |
| `POST /api/datasets/<clip>/prepare` | Extract frames, `frame_times.json` and seekable playback copies; never drafts labels |
| `GET /api/datasets/<clip>/page` | Redirects to the clip's page |
| `GET /api/datasets/<clip>/record` | The clip's record as JSON (blind until locked) |
| `GET /api/datasets` | Every clip, each with `clipStatus` (status, reasons, blockers with next steps) and its `study` |

## 9. Adding QA to a new project

Every app built on the tracker gets the same QA setup. Telescope (`/motor`) and hand-tremor are the reference implementations; templates live in `docs/templates/qa/`.

1. **Register the project.** `<SpatialTrackerProvider project={MANIFEST}>` with a stable `id` (lowercase, dashes). Studies are filed under that id and show up in Studio › Powering under the project.
2. **Allow the capture entry point.** Import `@spatial-tracker/sdk/capture` (no Studio, Three.js, MediaPipe or ONNX). If the app guards its SDK imports, add `/capture` to the allowlist.
3. **Add a Record control.** `useSessionRecorder` with `projectId`, `surface` (the screen) and `study` in its metadata, plus the app's commit, SDK build and defaults (template: `RecordToStudy.example.tsx`). List studies with `fetchStudies` so the person can pick one, and see what footage each is asking for.
4. **Write the questions down.** `qa/<surface>.studies.json` (template: `surface.studies.json`). Each study has a question, what success looks like, the approaches worth comparing, its label kinds and mode, its scorer (`gesture-events` for clicks, `drag` for pinch-and-drag (takes hold, drops, jitter while held still, false grabs and unintended closes; windows `grab` / `hold` / `aim` (open hand moving the cursor, which is a gesture, not rest) / `rest` (hand lowered or deliberately idle), with optional `hand` and `nearFace`), `hold-stability`, `aim-hand`, `readout`, or a new one in `scripts/lib/scorers/`), and the first footage requests with expected counts. Add `"qa:studies": "node ../spatial-tracker/scripts/qa-studies.mjs --file qa/<surface>.studies.json"` to the app's scripts and run it once the hub is up; it also links `.local-data/tracker-footage` to the project's footage.
5. **Say what good looks like.** `qa/<surface>.goal.json` (template: `surface.goal.json`):
   - `baselineRecipe`: the app's single defaults file (models, bindings, settings) that experiments start from and promotions edit
   - `replay`: profile, full-stack, and the tasks the app uses
   - `hardChecks` and `hypothesisMetrics` on the study scorer's metrics
   - `tunables`: models and gesture bindings included, otherwise changes to them are never promotable
6. **Optional: sim-live.** If the app's behaviour can't be replayed offline (browser models, pose, app-specific responses), add the app-side hook (accept a hub clip as the video source, tap the trace, post the run) and declare `simLive.command` in the goal file (§3).
7. **Check it end to end.**
   1. The project's studies appear in Studio › Powering.
   2. Record a clip into a study, then label and confirm it, then promote it.
   3. Run `eval-footage --study <ref> --baseline`, then `study-experiment --study <ref> --experiment <spec>`.
   4. Open the study page and confirm the gold footage, the graded runs and the leaderboard are there.

## 10. Readouts: the app's own verdicts, live and on footage

Most apps judge frames themselves ("is the palm facing the screen?", "is the hand still?", "was that a click?"). A **readout** makes that judgment visible and gradeable. The app pushes one frame per evaluation with its verdict, its reason, and the numbers and limits behind it:

```ts
import { createReadout } from "@spatial-tracker/sdk/capture";

const readout = createReadout({ id: "guided" });   // prints with ?readout=guided (or ?readout=1)
readout.push({
  state: "running/capture", verdict: "GREEN", reason: "ok", fix: null, holding: true,
  subjects: [{ id: "L", reason: "ok", checks: [
    { id: "facing",  value: 0.92, limit: { op: ">=", start: 0.72, hold: 0.60 } },
    { id: "shiftMm", value: 3.2, unit: "mm", limit: { op: "<=", start: 15, hold: 20 } },
  ] }],
});
```

Limits come in pairs: `start` is the stricter one to begin with and `hold` the looser one once running, so a value at the edge doesn't flicker. One push serves three uses:

1. **Live, while you test.** With `?readout=<id>` the console prints `[readout:guided] running/capture GREEN ok fix=- | L facing 0.92 >=0.60 ✓ shiftMm 3.20mm <=20 ✓ → ok`, at most twice a second and at once when the verdict changes. Filter the console by `[readout`. An app can keep its own flag: `createReadout({ id: "guided", print: params.has("guidedDebug") })`.
2. **In every recording.** The tracker's recorder (`useSessionRecorder`, the Gym's Rec Test) attaches the newest readout frame to each live-trace row, so a recording's as-recorded run carries the app's verdicts frame by frame with no extra wiring.
3. **On prepared footage.** Drive the app with a recorded clip instead of the camera (sim-live, `?simDataset=<clip>`, §3). The same code pushes the same frames and they land in the run's trace. A driver that taps the page directly can read `globalThis.__spatialReadouts.drain()`.

Grade them with the `readout` scorer: set `"scorer": "readout"` on the study, or pass `--scorer readout`. Benchmark windows say what should be true over a stretch of the original video. Kind `ok` (or `green`, `pass`, `good`) means the readout should pass; any other kind is the reason it should give (`turned`, `moving`, `too-far`; `-` and `_` are the same). The study's `scorerOptions.expect` maps other names. It reports agreement, frames let through as ok that shouldn't be (`falseOkPct`), good frames blocked (`falseBlockPct`), flicker, how long the verdict takes to settle, and for each check its values per window kind. Where the kinds separate, it gives a suggested limit halfway between them. That replaces copying console lines by hand: "facing reads 0.64–0.70 while the palms are clearly turned; it runs with hold 0.60; set start ~0.78, hold ~0.74".

```bash
node scripts/score-clip.mjs --clip <id> --scorer readout                       # against the approved benchmark
node scripts/score-clip.mjs --clip <id> --run as-recorded,sim-branch-x --scorer readout --html out/readout.html
```

### Hypothetical benchmarks

The approved benchmark is the only one that counts. You can still score against one nobody has approved yet, to tune before the person has time:

```bash
node scripts/score-clip.mjs --clip <id> --benchmark draft --scorer readout --html out/hypothetical.html    # the clip's drafted windows
node scripts/score-clip.mjs --clip <id> --benchmark expect.json --scorer readout                         # your own expectations: [{kind, startSec, endSec}]
node scripts/score-clip.mjs --trace trace.jsonl --benchmark expect.json --scorer readout                 # any trace, no vault clip
```

Every result and page says **HYPOTHETICAL benchmark** in its header. These results are never written into the vault: they don't count toward the arena, a grade on the study page or a promotion. The labelling page never shows them, so whoever approves that benchmark later isn't steered by them. Once the person approves the benchmark, re-run against `--benchmark gold`.

## 11. Context: the goal and the person's own words

What a study is for, and what a recording was for, come from the person, never from an agent's guess:

- **Study:** `question` (one question) and `success` (what would make them say it's fixed). A study a recording created starts with the placeholder "Not written yet…", and its readiness reads **Needs a goal** until someone answers. `POST /api/studies/<p>/<s>/<study>/definition {"question": "...", "success": "..."}` changes only what it names.
- **Recording:** `goal` (what they were trying to do), `feelsWrong` (what felt wrong; "nothing" is an answer, empty is not) and optional `expected`, kept in `footage/<clip>/context.json`. The Gym asks right after Stop. Apps can pass `context` in the recording metadata, and anyone can fill it in later with `POST /api/datasets/<clip>/context {"goal": "...", "feelsWrong": "...", "by": "<who said it>"}` or on the labelling page.

Missing answers are listed with the question to ask on the clip page, the study page, the README ("Missing context: ask the person, never guess"), `record.json` and `draft-gold.mjs brief`. An agent that finds them missing asks the person; it never fills them in itself.

## 12. When tuning isn't enough: the debugging ladder

Model, setting and binding experiments only search the space the current code allows. When they plateau, or the readout diagnosis points past configuration, go down the ladder. It is ordered cheapest first, and each rung has its own tool and its own kind of evidence:

| Layer | Question | Evidence | What to try | How it runs |
| --- | --- | --- | --- | --- |
| Benchmark | Is the gold right, and does it measure the goal? | Disagreement everywhere; the person's "what felt wrong" doesn't match the label kinds | Re-review drafts; change label kinds or scorer (`.../definition`) | Labelling page |
| Perception | Did the tracker see what was there? | Frames with nothing tracked inside windows (`noSubjectFrames`), the overlay video, `hands[]` in the trace | Another model (models axis), camera, light, framing | `study-experiment` models axis; new footage request |
| Signal | Do the numbers the app computes separate good from bad? | Readout `checks` per kind: overlapping ranges mean no limit can work | A new measurement (an algorithm change) | Code candidate (below) |
| Limit | Is a limit on the wrong side of the data? | Readout `vsKinds.*.suggestedStart`, diagnosis `[limit]` | A config change | Settings axis; `--candidate <recipe>` |
| Logic | Are values and limits fine but the verdict flickers or comes late? | `flipsPerMin`, `medianSettleMs`, the verdict lane in the workstation | Hysteresis, minimum hold time, window length | Settings axis if it's a setting, else a code candidate |
| Approach | Is this the right way to reach the goal at all? | The goal is still missed after the rungs above | A different gesture, a different signal, a different model stack | A thesis plus code candidates, side by side on the same gold |

`score-clip.mjs --scorer readout` prints this diagnosis per layer (`[limit]`, `[signal]`, `[logic]`, `[perception]`, `[benchmark]`), each with its evidence and what to try.

**Code candidates** (algorithm or logic changes, in the app or in the tracker) are tested the same way as settings: on the same gold footage, graded by the same scorer, logged as experiments with the commit that ran.

1. **Write the thesis first:** what you observed, why you think it happens, what the change will do, and which events should vanish or appear (`--thesis`, the format in `scripts/lib/thesis-check.mjs`). A thesis that predicts nothing can't be wrong, so it can't teach anything either.
2. **Make the change on a branch in a worktree**, never in the checkout the person is using: `git worktree add ../<app>-try-<topic> -b try/<topic>`.
3. **Run it on the footage:**
   - App code: point the experiment at the worktree's goal file. Its `simLive.command` runs from that worktree, so the app's new code drives the footage as if live: `node scripts/study-experiment.mjs --study <ref> --experiment <spec with no axes> --goal ../<app>-try-<topic>/qa/<surface>.goal.json --sim-live`.
   - Tracker code: `node scripts/eval-footage.mjs --goal <goal> --study <ref> --candidate-src ../spatial-tracker-try-<topic> --thesis thesis.json`.
   - Studio Gym code: `npm run studio` in the worktree, then `node scripts/gym-sim-live.mjs --clip <id> --studio http://localhost:5173/ --run-id sim-try-<topic>`.
4. **Compare on the study page.** The workstation lines up the original video, gold, the baseline run and the candidate run, with lanes, the IN/OUT table and curves; the leaderboard ranks them on the same gold. The thesis verdict (NO_EFFECT, MISSED_TARGET, SIDE_EFFECTS, CONSISTENT…) says whether it worked for the reason you gave. Log what you learned as an insight either way: a thesis that failed rules a layer out.
5. **Ship through review.** A candidate that beats the baseline on gold, for the reason its thesis gave, becomes a PR on its branch. Code is never promoted by writing a defaults file.

An approach that changes what the person does (a different gesture for "select") needs footage of people doing it: add a footage request per variant. A gesture A/B is only graded on footage where that gesture was performed (`performed`, §4).

## 13. The Studio Gym as a QA arena

The Gym is a project like any other (`projectId` `tracker`, surface `gym`), with one study per scenario:

- **Solo scenario** (e.g. Hands): study `tracker/gym/<scenarioId>` (`solo-hands`). Its defaults are the category's default model, that model's serving params, and `gymScenarioOverrides[<scenarioId>]` (bindings, calibration, action shapers) in the hub's defaults document. The Gym lays these over the scenario's built-in bindings whenever you enter it.
- **Stack** (e.g. Expert sky): study `tracker/gym/<stackId>`. Its defaults are that stack in the hub's defaults document (`stacks[<id>]`), which is what Save to Stack also writes.

**Rec Test** in the Gym files the recording into that study. With **Screen** ticked (the default), the browser first asks which tab to share: pick this one. The tab is recorded as `screen.*` beside the camera and overlay. When someone says "it wasn't working", you can watch what really happened on screen instead of trusting the trace's account of it. On the review pages it's the as-recorded run's video. It carries the full live settings (`recipe`, what its as-recorded run is graded with), the scenario's saved defaults at that moment (`savedRecipe`: what the Gym runs on a fresh entry, without anything tuned live; the study's baseline), what was performed, where the defaults live (`defaultsTarget`), and label kinds from the actions that were live (`select`, `dismiss`, `rest`). After Stop it asks "What were you trying to do?" and "What felt wrong?" (skip leaves them explicitly missing). The study page link appears next to the saved chip, and Studio › Powering lists Gym studies under **Gym studies (this Studio)**.

From there it's the same loop:

```bash
# 2. context (if skipped after Stop): the labelling page asks too
curl -s -X POST localhost:8770/api/studies/tracker/gym/solo-hands/definition -H 'content-type: application/json' \
  -d '{"question": "Does a pinch click exactly once?", "success": "Every deliberate pinch clicks once; resting hands never click"}'
# 3. benchmark
node scripts/draft-gold.mjs brief --clip <id>   # then sheet / save / strips / check; the person approves on /api/datasets/<id>/label
# 5. iterate. As if live: the clip through the Gym itself, browser models exactly as live (run sim-live-defaults)
node scripts/gym-sim-live.mjs --clip <id>
# offline replay with the scenario's saved defaults, read live from the hub (run replay-defaults)
node scripts/eval-footage.mjs --study tracker/gym/solo-hands --baseline
node scripts/study-experiment.mjs --study tracker/gym/solo-hands --experiment experiments/<id>.json
# 6. promote the winner into the scenario's saved defaults (Studio picks it up live)
node scripts/study-experiment.mjs --study tracker/gym/solo-hands --promote-run <runId>
```

**Replay vs. as if live.**
- **Settings and gesture remaps** are judged by exact tape replays of the recording's own engine tape (§4), so they equal the Gym by construction.
- **Offline replay** (`eval-footage`) runs the hub's backend build as a stand-in for a browser model (`config.replayStandIn`). On the drag clip it saw pinches twice as often as live, so it is a screen only (REPLAY_FIDELITY.md).
- **Model swaps** need `gym-sim-live.mjs`, one config at a time, compared with sim-live of the current model on the same clip.
- **A code candidate:** run `npm run studio` in its worktree and pass `--studio http://localhost:5173/ --run-id sim-try-<topic>`.

Promotion goes through the hub (`POST /api/studies/tracker/gym/<study>/promote`), which reads and writes the defaults under one lock and broadcasts `defaults_updated`, so Studio applies it at once and its next save keeps it. It refuses when:

- the run isn't a promotable winner;
- the arena isn't ready;
- the scenario's defaults changed since the experiment ran (the experiment logs a `baselineSha`);
- a change has no saved home in that scenario (e.g. a solo scenario's `interactionConfig`).

`force: true` overrides the first three and records that it did. It also refuses a withdrawn result.

**A promoted setting that needs new engine code** (like the two pinch settings of 2026-12-04) does nothing in a Studio built before that code. Rebuild Studio (`make studio-build`) and reload. Then make one Rec Test: the hub's tape check on it is EXACT only if the live build applied the setting (Rules 17). `GET /api/studies/tracker/gym/<study>/defaults` shows the current defaults (the newest recording's `savedRecipe` with anything promoted since laid over it), their fingerprint, and `liveUnsaved`: what that session ran that isn't saved. A whole-document save from a client that predates `gymScenarioOverrides` keeps them.

## 14. How it's organized: two zones, and where results flow

Every study lives in one of two zones, and every result flows to one place:

```
            Projects zone (apps built on the tracker)              Gym zone (the tracker itself)
            projects/<app>/<surface>/<study>                       projects/tracker/gym/<scenario | stack>
            Studio › Powering › <app>                              Studio › Gym (under the stage) · Powering lists all
                     │                                                        │
   goal / Record / Add footage → context → benchmark → arena → iterate   (the same loop, §0)
                     │                                                        │
            promote (--goal)                                         promote (hub)
                     ▼                                                        ▼
   the app's defaults file + hub project  ── product value      Gym scenario/stack saved defaults (this machine)
                     │                                                        │
         --propose-upstream ─────────────────────────────────►  experiment in tracker/gym/<stack>, proven on Gym footage
                                                                              │ ships in a PR (factory defaults)
                                                                              ▼
                                                     BUILTIN_STACKS / scenario plugin defaults: every new install
                                                     and every new project built on that stack starts from it
```

- **Projects zone.** An app's studies answer the app's questions with the app's footage. A win is product value: it goes into the app's own defaults file (`--promote-run --goal`). Studio › Powering shows each app's studies under the app.
- **Gym zone.** The tracker's own studies, one or more per Gym scenario or stack. Each one starts from:
  - **a goal:** New study in the zone under the Gym stage, tied to that scenario;
  - **a recording:** Rec Test;
  - **an upload:** Add footage.

  "Record here" picks which of the scenario's studies Rec Test files into. A win goes into that scenario's or stack's saved defaults through the hub, and the Gym runs with it at once.
- **Project → tracker.** A project's proven win may hold for every app on the same stack, or it may be specific to that app. `study-experiment.mjs --study <app study> --promote-run <runId> --goal <goal> --propose-upstream` doesn't assume either. It turns the run's changes into a ready-to-run experiment in `tracker/gym/<stackId>`, the stack named by the app's `activeStackId` (or `--stack`). It also logs a note in both studies and adds a footage request. The stack only changes if that experiment wins on the stack's own gold footage.
- **Tracker → future projects.** Gym promotions are saved on this machine's hub. Out of the box, new installs and new projects start from the factory defaults in code. The Gym zone lists what has been promoted here but isn't in the factory yet ("Saved on this machine, not yet in the tracker's factory defaults"). Once those changes hold up on more footage, ship them in a PR: change `BUILTIN_STACKS` in `src/core/defaults-store.ts` for a stack, or the scenario plugin's `soloActionBindings` and the factory category default for a solo scenario. The study's promotion note has the exact diff.
- **Tracker → existing projects.** An app copies its preset stack once (Powering › Preset), so later stack improvements don't reach it by themselves. To take them, re-apply the preset, then run the app's own studies to confirm nothing regressed for that app.

Every arrow above runs through a study, so each move from one place to another is backed by a graded result on gold footage.
