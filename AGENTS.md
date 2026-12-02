# AGENTS.md — Engineering Playbook for `wpulier/spatial-tracker`

Welcome! This repository houses the standalone **Spatial Tracker Perception Hub (`service/` on `:8770`)**, **Studio SPA (`studio/`)**, and portable **`@spatial-tracker/sdk` (`src/`)**.

Read [ARCHITECTURE.md](./ARCHITECTURE.md) before changing transport, store controllers, manifest definitions, or worker pools.

QA with real footage is organized as studies, one question each, per app screen: read [docs/QA_STUDIES.md](./docs/QA_STUDIES.md) before labelling footage, running experiments or reporting results. Gold labels come from the original video only, and results on clips that aren't VALID are exploratory.

The loop is the same for every app and for the Studio Gym (§0 of that doc): capture, context, benchmark, arena check, iterate, promote. Before drafting or experimenting, check the person has said what the study is for (`node scripts/draft-gold.mjs brief --clip <id>` exits 2 when they haven't) and ask them rather than guess. Draft benchmarks with `scripts/draft-gold.mjs`; a person approves them. Score against unapproved (hypothetical) benchmarks with `scripts/score-clip.mjs --benchmark draft|<file>`, and say "hypothetical" whenever you report those numbers. When settings stop helping, work down the debugging ladder (§12): code candidates go on a branch with a thesis written first.

---

## Core Guardrails

1. **Never commit directly to `main`.** Downstream apps consume `file:../spatial-tracker` locally and `github:wpulier/spatial-tracker#main` in CI/production. Always work on a feature branch (or isolated `git worktree`) and merge via a green CI PR.
2. **Keep `@spatial-tracker/sdk` 100% domain-agnostic and lean.**
   - Never import host-app code, Next.js modules, or app-specific ports/names inside `src/` or `service/`.
   - Never statically import or re-export `abc-benchmark.ts`, `lab-benchmark-controller.ts`, `SpatialTrackerStudio`, `three`, or `@pixiv/three-vrm` from `src/provider.ts`, `src/overlay.ts`, `src/phone.ts`, or `src/core/*` (enforced by TypeScript AST walker in `src/boundary.test.ts`).
3. **Single source of truth for models & capabilities.**
   - When adding or editing backend models, modalities, download keys, aliases, or `dimensionSupport`, run `make manifest-sync` so `manifest/spatial-tracker-manifest.json` and `src/core/generated-manifest.ts` stay synced. Never hand-edit `src/core/generated-manifest.ts`.
4. **Respect the ML process boundary.**
   - Keep the `:8770` Hub parent free of heavy ML sessions (ONNX, MLX, PyTorch). Route `worker-onnx` models through `realtime` and `worker-heavy` models through `heavy` via `MlWorkerSupervisor`.
   - Always forward resolved `engineId` / `mirrorX` explicitly over worker IPC, and report fallbacks/errors honestly in `routingStatus` (never credit a model with `live` when a fallback or passthrough ran).
5. **Preserve control-plane & lifecycle invariants.**
   - Use `HubControlClient` (`src/runtime/hub-control-client.ts`) as the sole control-plane client (`:8771/?channel=control` WS with verified handshake + `/api/events` SSE fallback).
   - Guard every async media/network/dynamic-import continuation in `TrackerStore` and controllers against unmount/disposal (`startSeq` / `lifeEpoch` / `AbortController`).

---

## Pre-PR Verification

```bash
make check          # Manifest drift + tsc --noEmit + Vitest + Studio build + Python Router/Supervisor tests
make audit          # (macOS hardware) All local models executed & contract-verified
make stress         # (against live :8770) Strict parity + 3-lane contention + --replace recovery
```
