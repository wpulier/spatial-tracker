# QA studies: answering questions with real footage

A **study** is one question an app wants answered about how the tracker behaves in it, answered with footage of real use. Examples from Telescope's `/motor`:

- `select-dismiss`: does a deliberate pinch select every time, and does nothing else fire?
- `two-hands-one-cursor`: with both hands up, which hand aims? The cursor flips between them.

A study holds the question, the approaches worth comparing, the footage that answers it, each recording's gold status, every experiment run on that footage, and what was learned. It has its own page that grows with each run, and it can ask a person for more footage. A project can have dozens of studies, and every project that uses the tracker gets its own tree.

The aim is to know which approach is best rather than guess. That only holds if the footage is labelled independently of the system being judged, and every result says which labels it stood on. The rules below enforce that even when nobody is watching the data.

---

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

1. **Record.** From the app, with the study chosen. The hub files the clip in `footage/` with the original video, overlay, live trace and metadata as separate files, logs `recorded`, and attaches the clip to the footage request it answers. Status: INCOMPLETE ("no labels yet").
2. **Draft labels from the original video.** A person on the labelling page (`/api/datasets/<clip>/label`), or an agent posting `events.json` drafted from `raw.*` frames. Windows start unconfirmed, and `draftedFrom` says where they came from. The labelling page also asks how many of each action the person actually performed, which becomes `scriptedCounts`. That number comes from the script or request, not from the list being checked.
3. **A person confirms.** On the labelling page they play each window against the video, tick it, and confirm with their name. That locks the exact bytes of `events.json` (`audit/labels_lock.json`). Agents cannot confirm (`agent`, `auto` and `ai` are refused).
4. **Mirror.** Recordings carry the mirror the live session used. Imported footage needs `POST /api/datasets/<clip>/meta {"evalDefaults": {"mirror": 0|1}}`, and only from someone who knows.
5. **Promote.** The labelling page offers **Promote to gold** once that is all that's left (or `POST /api/datasets/<clip>/promote`). It runs the label rubric, says what failed if anything did, and marks the clip verified. Study clips never move; only their recorded stage changes. Status: VALID.

What breaks trust: editing `events.json` (or `timeline.json`) behind the hub's back turns the clip INVALID until a person confirms again. Saving edits to locked labels through the hub drops the lock (the labelling page asks twice), and the clip goes back to INCOMPLETE. Re-confirming identical labels keeps the same bytes and fingerprint, so earlier results stay current.

### The blind gold pass

Labels must not be shaped by what the system did:

- The labelling page plays only the original footage. It never loads the overlay, the live trace or any score.
- Until a clip's labels are locked, its page, its study page, the README and the embedded JSON hide that clip's experiment numbers and scores. They show only how many results exist. A run's verdict, summary and thesis result stay hidden until every clip in that run is locked.
- While labelling a clip, an agent must not open its overlay, trace, scores or experiment results. The README for every study repeats this.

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

### Study readiness

| State | Means | Next |
| --- | --- | --- |
| Empty | No footage | Record into it, or add footage recorded outside the app |
| Needs gold | Footage, but no VALID clip | Labelling page (spot-check for frame-exact studies) |
| Needs a baseline | Gold clips, but no scored run | `--baseline`, or a sim-live run |
| Ready for QA | At least one gold clip with a scored run | Experiments |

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
  "engine": "replay",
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

  Every config is replayed on every gold clip and posted as run `exp-<experiment>-<config>`, which the hub grades. Settings and gesture remaps replay from the landmark cache (seconds); a model swap needs the hub once per model. Each config is logged to the study with its runs, verdict and per-clip numbers, and the study page shows them.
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
- **Write insights** once experiments on gold footage say something: `POST .../log {"event": "insight", "text": "...", "approach": "<id>", "evidence": ["<experiment at>"], "by": "<name>"}`. Insights head the study page and the screen's index.
- **Notes** (`{"event": "note", "text": ...}`) record anything else worth keeping in the log.

## 6. Picking up a study (for agents)

1. Read the study's `README.md`. It is rebuilt on every change and lists each clip's blockers with the next step for each.
2. Check the live status: `node scripts/eval-footage.mjs --clip-status --study <p>/<s>/<study>` or `GET /api/studies/<p>/<s>/<study>/record.json`.
3. No gold footage yet? Get it there: draft windows from the original video, and ask the person to confirm them on the labelling page. If the footage can't answer the question, add a footage request and tell the person what to record.
4. With gold footage, run each approach as an experiment and write the insight. Report results on INCOMPLETE clips as exploratory, every time.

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
| `GET /api/datasets/<clip>/label` | The labelling page (original video only; frame-exact studies go to the spot-check) |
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
4. **Write the questions down.** `qa/<surface>.studies.json` (template: `surface.studies.json`). Each study has a question, what success looks like, the approaches worth comparing, its label kinds and mode, its scorer (`gesture-events`, `hold-stability`, `aim-hand`, or a new one in `scripts/lib/scorers/`), and the first footage requests with expected counts. Add `"qa:studies": "node ../spatial-tracker/scripts/qa-studies.mjs --file qa/<surface>.studies.json"` to the app's scripts and run it once the hub is up; it also links `.local-data/tracker-footage` to the project's footage.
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

