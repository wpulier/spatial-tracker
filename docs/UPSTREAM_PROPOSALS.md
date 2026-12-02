# Upstream Proposals: Improving Spatial Tracker From Separate Projects

Consumer repos (`telescope`, `hand-tremor`, or any newly spawned project) are **strictly separate repositories** from `spatial-tracker`. Never edit `../spatial-tracker` silently inside a consumer feature or leak app-specific names into `@spatial-tracker/sdk` or `service/`.

Instead, use this two-step loop so discoveries made in any consumer repo cleanly upgrade Spatial Tracker for **every** project.

---

## Step 1: Prove It Inside Your Consumer Repo (Zero Tracker Edits)

1. **Better model configs / calibration / serving parameters**:
   - Tune in your repo's `src/tracker-project.defaults.json` and validate with QA Studies (`docs/QA_STUDIES.md`).
2. **A brand-new model not yet in Spatial Tracker**:
   - Prototype locally inside your consumer repo (e.g. `experimental-models/`) and register it at runtime via `POST http://127.0.0.1:8770/api/registry/register` (`external-push`) + `POST /api/frame`, or register a browser plugin via `registerModel()` from `@spatial-tracker/sdk/provider`.

---

## Step 2: Choose the Right Upstream Channel

Spatial Tracker supports two complementary upstream pathways (see also [docs/QA_STUDIES.md §14](./QA_STUDIES.md)):

1. **Proven win on an existing built-in stack → Gym Study (`study-experiment --propose-upstream`)**:
   If your app is built on a built-in Tracker stack and a QA Study run beat baseline on gold footage, turn that win straight into a Gym study experiment:
   ```bash
   node ../spatial-tracker/scripts/study-experiment.mjs --study <app>/<surface>/<study> --propose-upstream <runId>
   ```
2. **New models, new reusable stacks, cross-project configs, SDK hooks, or bugs → Structured Proposal Packet (`npm run tracker:propose`)**:
   From inside any consumer repo:

```bash
# Winning calibration / serving params / model config
npm run tracker:propose -- --kind config-tuning \
  --title "Lower deadzone & faster beta for high-speed arm tracking" \
  --summary "Reduces lag by 35 ms on fast throws with zero idle jitter." \
  --study hands-pose-baseline --grade "A (93)"

# New reusable multi-modality stack preset
npm run tracker:propose -- --kind new-stack \
  --stack-id hands-mocap-fast --categories hands,pose \
  --title "Fast Hands + 3D MOCAP stack preset"

# Brand-new model not yet in spatial-tracker
npm run tracker:propose -- --kind new-model \
  --model-id backend:fast-throw-pose --category pose \
  --runtime onnx --pool worker-onnx \
  --dims pose:biomechanics,pose:avatar-3d \
  --weights-url "https://..." --license Apache-2.0 \
  --title "Add FastThrowPose 3D ONNX runner"

# Missing SDK primitive or reproducible bug
npm run tracker:propose -- --kind sdk-feature --title "..." --summary "..."
npm run tracker:propose -- --kind bug --title "..." --summary "..."
```

What happens automatically:
1. A versioned copy is saved inside `<consumer-repo>/tracker-proposals/<id>.json`.
2. The packet is posted to `POST http://127.0.0.1:8770/api/proposals` (stored in `~/.spatial-tracker/proposals/`, with automatic filesystem fallback if `:8770` is offline).

---

## Step 3: Triage & Graduate Inside `spatial-tracker`

From inside `spatial-tracker`:

```bash
# List all pending proposals across every consumer repo
make proposals

# Inspect one proposal + its exact Tracker adoption checklist
node scripts/triage-proposals.mjs --show <proposal-id>

# Mark status after merging a domain-agnostic Tracker PR
node scripts/triage-proposals.mjs --set-status <proposal-id> --status shipped --pr "https://github.com/wpulier/spatial-tracker/pull/..."
```

When graduating any proposal into `spatial-tracker`:
- Work in an isolated branch/worktree (`never commit to main`).
- Keep names, models, and stacks **100% domain-agnostic** (`src/boundary.test.ts` enforces this).
- Follow `ARCHITECTURE.md` §3 (`builtin_plugins.py` / `export_manifest.py` / `defaults-store.ts`), run `make manifest-sync && make check`, and verify in Gym / QA Studies before merging.
