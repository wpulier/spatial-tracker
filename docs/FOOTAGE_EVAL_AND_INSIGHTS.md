# Footage-to-Insights Evaluation & Model-Selection QA Playbook

> **Older playbook (November 2026).** The commands, file formats and the root-cause taxonomy still hold.
> **Superseded:** offline replay (`eval-footage`) and the multi-model suites below no longer rank settings or
> pick models on their own. Offline replay of a browser model measured pinches twice as often as live on the
> drag clip, so it is a screen.
> - Settings and gesture remaps are judged by exact tape replay (QA_STUDIES.md §4).
> - Model swaps are judged by sim-live.
> - Promotion follows QA_STUDIES.md › Rules that keep results true.
>
> New work starts at [QA_STUDIES.md](QA_STUDIES.md).

Spatial Tracker treats **pixel-verified real footage** as the source of truth for model selection, geometry math, and gesture FSM tuning. No default model swap or threshold change should ever ship on intuition alone—every change must be measured end-to-end across real human clips and locked with regression fixtures.

---

## 1. End-to-End Closed Loop (Dataset Vault ↔ Full-Stack Replay)

```mermaid
flowchart LR
  A["Gym / Sandbox Dual-Capture<br/>(raw + overlay + live_trace.jsonl)"] --> B["Dataset Vault<br/>~/.spatial-tracker/datasets/<br/>untagged → staging → verified"]
  B --> C["scripts/eval-footage.mjs<br/>Sequential :8770 Extract +<br/>Exact TS SpatialGestureEngine"]
  C --> D["4-Layer Root-Cause Diagnostics<br/>L1 Detector · L2 Geometry<br/>L3 Temporal FSM · L4 Consumer"]
  D --> E["Targeted Fix +<br/>Parameter Plateau Sweep"]
  E --> F["Locked Unit Tests +<br/>Consumer Sim Zone Video QA"]
```

### Interoperability Contract with `service/datasets/`
- `scripts/eval-footage.mjs` natively consumes **both**:
  - **Dataset Vault** datasets under `~/.spatial-tracker/datasets/{untagged,staging,verified}/<id>/timeline.json` (`v2.0`, schemas `hand-4state-v1` / `sky-6action-v1` / `bystander-isolation-v1`), and
  - **Standalone reference packages** (`gesture_timeline.json` `v1.1` + `*_frames/frame_%04d.jpg`, such as `IMG_7850`).
- Every run exports a Vault-compatible `trace.json` alongside `eval-report.json` and `eval-report.md`, matching `service/datasets/evaluator.py`'s canonical 4-state mapping (`double_pinch` > `pinch` > `palm` > `rest`) and nuance stress sub-scores.

---

## 2. Running Full-Stack Footage Evaluations

```bash
# Head-to-head A/B comparison across hand models (caches raw 21-pt landmarks in ~/.spatial-tracker/eval-cache/)
node scripts/eval-footage.mjs /path/to/dataset \
  --engine backend:mediapipe-hands,backend:apple-vision-hands \
  --out /tmp/eval-run

# Or via Makefile shortcut
make eval-footage DATASET=/path/to/dataset ENGINE=backend:mediapipe-hands,backend:apple-vision-hands

# Full production stack QA (hands + face + CoreML depth + 1P Lock subjects!)
node scripts/eval-footage.mjs /path/to/dataset \
  --engine backend:mediapipe-hands \
  --full-stack \
  --out /tmp/eval-fullstack

# Fast (<500ms) replay + parameter plateau sweep + before/after delta diff
node scripts/eval-footage.mjs /path/to/dataset \
  --engine backend:mediapipe-hands \
  --sweep \
  --compare-to /tmp/baseline/eval-report.json
```

> **Tip:** Once a clip's sequential detector landmarks are extracted once (~25–60s for 1,704 frames), every subsequent L2 Geometry or L3 FSM iteration replays all 1,704 frames through the exact production TypeScript `extractHandAnatomy` + `SpatialGestureEngine` in **`< 500 ms`**. Always pass `--refresh-cache` after modifying a Python/ANE detector runner (L1).

---

## 3. 4-Layer Root-Cause Attribution Taxonomy

Every disagreement span and failed nuance card in `eval-report.md` is automatically tagged to the failing pipeline layer so engineers fix the real cause instead of masking bugs with hacks:

| Tag | Layer | Meaning | Proven Fix Pattern |
| :--- | :--- | :--- | :--- |
| `L1_DETECTOR_DROPOUT` | Detector / Stage-0 | Hand missing or dropped by `1P Lock` | Check `RunningMode.VIDEO` tracking, Stage-0 close-hand scale/depth gates (`scene_graph.py`), and `apple-vision-worker` `autoreleasepool` |
| `L1_HANDEDNESS_FLIP` | Detector | `palmFacing < 0` on palm-forward hands | Verify `mirrored=False` vs `mirrored=True` anatomical chirality parity against Apple Vision ANE |
| `L1_Z_HALLUCINATION` | Detector / 3D | Crisp 2D contact (`pad2d < 0.22`) blown up by phantom monocular `dz` | Distinguish curled pinch loops (`fingerStraightness < 1.55`) from straight-at-camera foreshortened pointing (`hand-anatomy.ts` + `hand_geometry.py`) |
| `L2_GEOMETRY_BIAS` | Geometry | Open hand pulled down (`pinchRatio << pad2d`) or Py/TS drift | Anchor coplanar palm-forward hands (`|palmFacing| >= 0.30`) to crisp 2D distal-pad ratio; keep `hand-anatomy.ts` and `hand_geometry.py` 100% synced |
| `L3_SLOT_BLINDNESS` | Temporal FSM | Non-primary `slot 1` pinching while `slot 0` is open palm | Dynamically route Case 3 (`activeSingleHandSlot`) to the actively pinching hand with clean pointer/anchor handoff |
| `L3_THRESHOLD_OVERLAP` | Temporal FSM | Soft palms false-pinching or sluggish release ceiling | Calibrate `(enter, exit, velExit)` in the verified separation gap (`pinched p95 ~ 0.16` vs `soft palm ~ 0.33`) and verify a wide plateau via `--sweep` |
| `L3_SKEW_OR_GRACE_LEAK` | Temporal FSM | 1–2f staggered 2H skew leaking pan or lingering in 160ms grace | Conditional onset skew guard gated strictly on closing Hand 2 (`ratio < 0.55`); instant deliberate 2H release + `130 ms` post-zoom pan shield |
| `L3_CLUTCH_MISLABEL` | Temporal FSM / HUD | Wrong gesture/channel label emitted during deadzone | Emit `grab-pan` / `activeChannel: "pan"` (`Pinch Drag · Ready`) inside clutch deadzone when `select` is non-pinch (e.g. `depth-poke`) |

---

## 4. Reference Benchmark Case Study (`IMG_7850`, 1,704 Frames)

Pixel-verified 4-state hand gesture clip (56.8 s, 29.97 fps, 43 contiguous segments = 12 primary 1H pans + 6 primary 2H zooms + 6 staggered 1–2f skews, 22 microscope-audited nuance cards):

| Metric | `backend:mediapipe-hands` Before → **After** | `backend:apple-vision-hands` Before → **After** |
| :--- | :---: | :---: |
| **Controller-Debounced Macro F1** | `75.43%` → **`98.93%`** (+23.50%) | `80.43%` → **`98.93%`** (+18.50%) |
| **Strict Physical Macro F1 (0-tol)** | `75.09%` → **`98.51%`** (+23.42%) | `80.06%` → **`98.50%`** (+18.44%) |
| **Interior Steady-State F1 (±1f)** | `77.65%` → **`100.00%`** | `82.23%` → **`100.00%`** |
| **Soft-Palm Rejection (`SP-01..03`)** | `12.90%` → **`98.39%`** (+85.49%) | `22.58%` → **`98.39%`** (+75.81%) |
| **Flat-Pad Pinch Hold (`FP-01..03`)** | `100%` → **`100%`** | `100%` → **`100%`** |
| **2H Skew Stability (`SK-01..06`)** | `100%` → **`100%`** | `100%` → **`100%`** |
| **Missed Primary Events (18 total)** | `6 / 18` → **`0 / 18`** | `5 / 18` → **`0 / 18`** |
| **Onset Latency (median / P95 abs)** | `-1f / 4f` → **`0f (0ms) / 1f`** | `0f / 2f` → **`0f (0ms) / 1f`** |
| **Release Latency (median / P95 abs)** | `5f / 17f` → **`1f (33ms) / 2f`** | `3f / 14f` → **`1f (33ms) / 2f`** |
| **Pinch-Tap Clutch Mislabels** | `27` → **`0`** | `34` → **`0`** |
| **Inverted `palmFacing`** | `99.7%` → **`0.2%`** | `0.3%` → **`0.3%`** |
| **Plateau Stability (`0.035..0.070`)** | Knife-edge | **`98.35% – 98.93%`** across full 2× sweep |

### Real-Chrome Full-Stack 3-Way A/B Matrix (`IMG_7850`, 56.9s Live Browser + `:8770`)

Measured via Telescope's real-Chrome Simulator Zone (`scripts/sim-footage.mjs --gt` + `scripts/sim-suite.mjs`), exercising live WebGL2 Sky rendering, CoreML Depth (`da2-coreml`), `1P Lock` (`botsort`), and exact per-frame `video.currentTime` programmatic status IN/OUT tracking:

| Rank | Hands Model | Composite Score | Debounced F1 | Lag-Aligned F1 | Active Events | Med IN / OUT Δ | Flickers | False Clicks | 0H Dropout | Live FPS |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **#1** | `backend:apple-vision-hands` (ANE 2D) | **80.21** | **82.38%** | **91.19%** | 17/18 (94.4%) | +178ms / +300ms | **1** | **1** | **0.0%** | **29.0 fps** |
| **#2** | `backend:mediapipe-hands` (Python 3D) | **74.87** | **80.67%** | **90.41%** | 17/18 (94.4%) | +203ms / +302ms | **3** | **1** | **0.0%** | **28.9 fps** |
| **#3** | `browser:mediapipe-hands` (Chrome WASM) | **34.08** | **51.51%** | **53.19%** | 10/18 (55.6%) | +379ms / -26ms | 4 | 2 | 16.03% | 10.7 fps |

> Both `:8770` engines deliver locked ~29 FPS and `0.0%` 0H dropouts (with `backend:mediapipe-hands` providing full 3D `worldLandmarks` Z-guard protection against straight-at-camera foreshortening, while `backend:apple-vision-hands` edges ahead on 2D-facing clips with 1 single flicker).

---

## 5. Programmatic IN/OUT Boundary Audit, Multi-Video Suites (5+ Scenarios) & Top-3 Human Review

Instead of visually image-sequencing recorded overlays to guess when a gesture turned ON or OFF, every simulation and offline eval run captures **programmatic status IN/OUT metadata** anchored directly to the source clip's exact `[0.000s, durationSec]` timeline (`scripts/lib/in-out-matcher.mjs`):

- **`session_metadata.json`** — recorded alongside every `simulation.mp4`, containing `recordingAnchor` (`startVideoSec`, `endVideoSec`, `durationSec`), `activeEngines`, `scores`, and the exact run-length encoded `programmaticInOutTimeline` (`[{ state, actualInSec, actualOutSec, durationMs, labels }]`) + discrete `selectEvents` / `deselectEvents`.
- **`in_out_comparison.json`** — exact 1:1 Ideal ↔ Actual boundary match per segment (`idealInSec → idealOutSec` vs `actualInSec → actualOutSec`, `inDeltaMs`, `outDeltaMs`, `iouOverlap`, `flickerCount`, `verdict: MATCH | TIMING_LAG | FLICKER | PARTIAL | MISSED`) plus `spuriousSegments`.

### Solving Across Multi-Scenario Suites (5+ Separate Videos — Zero Overfitting!)

Never tune a stack to a single video. Define a suite manifest JSON listing 5+ distinct clips (e.g., seated close-up, standing 2.5m away, bystander walk-behind, dim room, fast pan/zoom/click) and run:

```bash
# Offline multi-video cross-scenario ranking (auto-discovers ALL verified clips in :8770 Dataset Vault!)
node scripts/eval-footage.mjs --vault-verified --engines backend:mediapipe-hands,backend:apple-vision-hands

# Or pass a custom JSON suite manifest across N local clips:
node scripts/eval-footage.mjs --suite /path/to/5-video-suite.json --out /tmp/offline-suite

# Live real-Chrome multi-video × multi-model suite + auto-archive into Vault evals/ + Top-3 review.html
# (inside consumer repo, e.g. telescope)
node scripts/sim-suite.mjs --vault-verified --top-k 3 --out .local-data/sim-runs/vault-top3-review

# Single Vault benchmark run in real Chrome (auto-loads playback.mp4 + timeline.json & archives into evals/)
node scripts/sim-footage.mjs --dataset telescope-hand-gestures-01 --hands-engine backend:mediapipe-hands
```

Suite manifest format (`suite.json`):
```json
{
  "name": "Solo Sky Control — 5-Scenario QA Suite",
  "models": ["backend:mediapipe-hands", "backend:apple-vision-hands", "browser:mediapipe-hands"],
  "topK": 3,
  "scenarios": [
    { "id": "seated-desk", "label": "Seated Desk (IMG_7850)", "video": "/abs/clip1.mp4", "gt": "/abs/gt1.json", "mirror": 0, "expectedSelects": 0 },
    { "id": "standing-far", "label": "Standing 2.5m Away", "video": "/abs/clip2.mp4", "gt": "/abs/gt2.json", "mirror": 1, "expectedSelects": 3 },
    { "id": "bystander", "label": "Bystander Behind Operator", "video": "/abs/clip3.mp4", "gt": "/abs/gt3.json", "mirror": 1, "expectedSelects": 2 },
    { "id": "dim-room", "label": "Low-Light Living Room", "video": "/abs/clip4.mp4", "gt": "/abs/gt4.json", "mirror": 1, "expectedSelects": 2 },
    { "id": "fast-nav", "label": "Rapid Pan / Zoom / Click / Shake", "video": "/abs/clip5.mp4", "gt": "/abs/gt5.json", "mirror": 1, "expectedSelects": 4 }
  ]
}
```

Every `sim-suite.mjs` run automatically retains MP4 recordings ONLY for the **Original + Top-K (default 3) ranked models** per scenario and emits a zero-server **`review.html`** (opens directly via `file://`) with:
- Cross-scenario Mean & Worst-Case Floor Leaderboard
- Synced side-by-side Original vs. Top-3 real-service overlay video playback (`0.25× / 0.5× / 1×`)
- Multi-lane programmatic Ideal vs. Actual IN/OUT timeline + click-to-jump mismatch table

---

## 6. Mandatory Model-Selection & Promotion QA Gate

Before changing **any** default model or project `recommendedModels` binding:

1. **Multi-Scenario Multi-Model Matrix:** Run `eval-footage.mjs --suite` and consumer `sim-suite.mjs` across ALL candidate engines and ALL available scenarios (target 5+ distinct clips), optimizing Cross-Scenario **Mean AND Worst-Case Floor**—never a single clip.
2. **Programmatic IN/OUT & Full-Stack `1P Lock` Check:** Verify `0.0%` close-hand drops (`0H` bug prevention), `>= 90%` active event match, crisp IN/OUT timing, and `0` spurious `depth-poke` / `shake-cancel` triggers.
3. **Plateau & Anti-Overfit Gate:** Run `--sweep` and verify Debounced Macro F1 stays within `<= 1.0%` across a `±25%` threshold neighborhood.
4. **Regression Lock:** Encode every solved failure mode as a deterministic unit test in `src/processors/*.test.ts` and `service/tests/` and pass `make check`.

---

## 7. Standardized QA HTML Output & Append-Only Progression Ledger

Every ground-truth QA session in a consumer repo (e.g. `telescope`) MUST produce two standardized zero-server HTML outputs without ever overwriting previous attempts:

1. **Per-Session Side-by-Side Review Workstation (`review.html`)** — emitted automatically by BOTH `sim-footage.mjs` (whenever `--gt` or `--dataset` is provided) and `sim-suite.mjs`:
   - Synced Original vs. Top-K real-scene `simulation.mp4` recordings (using clean local `media/` symlinks for Safari/Chrome `file://` compatibility)
   - Multi-model Ideal vs. Actual IN/OUT timeline + Green/Red agreement diff strip
   - Synced Live Scene Camera Response SVG chart (Sky FOV dive + Pan °/s spikes + live playhead HUD)
   - Clickable 18-event Visual Ideal vs. Actual IN/OUT Gantt chart & boundary delta table
2. **Append-Only Progression & Experiment Audit Ledger (`.local-data/qa-ledger/`)** — maintained automatically by `scripts/lib/qa-ledger.mjs`:
   - `ledger.json`: immutable history of every QA attempt (monotonic `attemptNumber`, git SHAs for both repos, `--label`, `--approach` tags, `--hypothesis`, per-model KPIs, per-segment verdicts, and automated bottleneck diagnosis)
   - `attempts/NNN_YYYYMMDD-HHMMSS_<slug>/`: preserved snapshot of each attempt's `review.html`, `suite-summary.json`, `suite-report.md`, and `media/` video symlinks — **never overwritten by later attempts**
   - `index.html`: zero-server Progression Dashboard plotting Composite Score, Debounced vs. Lag-Aligned F1, Median IN/OUT latency, Clean MATCH count, Approach-to-Approach segment diffing (`Attempt A → Attempt B`), and 1-click links into any historical attempt's live-video `review.html`

```bash
# Standardized append-only QA attempt command (never overwrites previous attempts):
node scripts/sim-suite.mjs \
  --vault-verified \
  --models backend:apple-vision-hands,backend:mediapipe-hands \
  --label "my-experiment-v3" \
  --approach "tag1,tag2" \
  --hypothesis "Clear statement of what changed and which bottleneck it targets."
```
