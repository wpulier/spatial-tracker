# Spatial Tracker Hub Architecture & Extension Guide

Spatial Tracker is a standalone, domain-agnostic real-time perception Hub (`service/` on `:8770`) and portable TypeScript/React SDK (`@spatial-tracker/sdk`) designed to scale cleanly across new models, modalities, ML frameworks, stacks, and independent consumer apps without bloat or drift.

---

## 1. System Topology

```mermaid
flowchart LR
  subgraph Consumers["Independent Consumer Apps (Zero Studio/Lab Bloat)"]
    R["React / Next.js / Vite Apps<br/>(@spatial-tracker/sdk/provider + /overlay)"]
    H["Non-React / Electron / Node<br/>(Headless TrackerStore)"]
    N["Native / Python / Robotics<br/>(HTTP :8770 + WS :8771 + VMC :39539)"]
  end

  subgraph Hub["Local Perception Hub Parent (~40-65 MB RAM · Zero Heavy ML In-Process)"]
    HTTP["HTTP API + Studio SPA (:8770)<br/>Fast socket-first --replace teardown"]
    WS["Control & Frame WS (:8771)<br/>?channel=control|frames|all<br/>Origin guard + snapshot-first ordering"]
    SRT["Blackmagic SRT (:9720) + XML (:8772)<br/>On-demand active lease"]
    SUP["MlWorkerSupervisor<br/>Per-child ownership · bg idle reaper"]
  end

  subgraph Workers["Isolated Execution Tiers"]
    ANE["Apple Vision ANE Worker (Swift)<br/>60fps Hands / Face / Body / CoreML"]
    RT["realtime Subprocess (ml_worker.py)<br/>ONNX · MediaPipe · RTMLib · RVM · YOLOE<br/>Silero VAD · Zero-DCE++ · YAMNet (max 4)"]
    HV["heavy Subprocess (ml_worker.py)<br/>MLX VLMs/STT/Grounding · PyTorch MPS<br/>3D HMR/SMPL-X (max 2 · 120s idle reclaim)"]
  end

  Consumers <-->|"REST + HubControlClient (WS -> SSE fallback)"| Hub
  Hub --> ANE
  SUP <-->|"Binary length-prefixed multiplexed IPC"| RT
  SUP <-->|"Binary length-prefixed multiplexed IPC"| HV
```

---

## 2. Core Architectural Pillars

### A. Thin, Crash-Proof Hub Parent & Split Subprocess ML Supervisor
- **Hub parent (`service/server.py`, `service/router/engine_router.py`)** handles HTTP, WebSocket, Blackmagic SRT, VMC OSC, multi-subject scene fusion, and fast in-process OpenCV (`inproc-fast`). Heavy/native ML runtimes run strictly out-of-process.
- **Split multiplexed pools (`service/router/ml_supervisor.py`, `service/ml_worker.py`, `service/router/ml_ipc.py`)**:
  - `realtime` (`worker-onnx`, `max_workers=4`, 240s idle TTL): ONNX, MediaPipe, RTMLib, RVM, YOLOE, InsightFace, Depth ONNX, Silero VAD, Zero-DCE++, YAMNet.
  - `heavy` (`worker-heavy`, `max_workers=2`, 120s idle TTL): MLX VLMs/STT/Grounding, PyTorch MPS metric depth, 3D mesh/splat models.
- **Key invariants**:
  - **Binary framing (`ml_ipc.py`)**: `[4B header_len][4B payload_len][JSON][raw bytes]` with `isolate_ipc_stdout()` redirecting stray C/Python library stdout to `stderr` before ML imports.
  - **Per-child ownership (`_ChildWorker`)**: Each child PID owns its own pending-call map, write lock, ready event, and `expected_stop` flag. Recycling or crashing an old child never cancels in-flight calls on a replacement, and rapid respawns preserve crash counts and crash-loop backoff.
  - **Background OS memory reclamation**: A daemon reaper thread reclaims idle worker processes independently of incoming image traffic, returning 100% of Metal/PyTorch RSS to the OS.
  - **Honest model attribution**: Fallbacks (e.g., missing optional Zero-DCE++ weights falling back to OpenCV CLAHE) and worker failures never credit the requested model with `state: "live"` or `framesFromModel: 1`.
  - **Exact frame geometry across IPC**: Zero-decode JPEG/PNG header probing (`_probe_image_dimensions`) + worker `imageDims` keep portrait/landscape hand geometry identical between `inproc`, `subprocess`, and ANE modes.

### B. Unified Push Control Plane (`:8771/?channel=control` + SSE Fallback)
- **Server (`service/router/ws_transport.py`)**: Enforces `origin_allowed()` on WS handshakes (`403 Forbidden` for untrusted browser origins), binds with `reuse_address=True`, and guarantees `hub.snapshot` is delivered as frame #1 before draining any updates queued during snapshot construction.
- **Client (`src/runtime/hub-control-client.ts`)**: Single `HubControlEvent` adapter feeding both WS and `/api/events` SSE fallback. Requires a verified control frame (`hub.snapshot` / recognized control event) and honors `controlWsChannel === "control"` from `/api/health` before suppressing SSE/polling—ensuring seamless backwards compatibility with older hubs.
- **Fast `--replace` restarts (`service/server.py`, `service/blackmagic.py`)**: Closes listening sockets (`:8770`, `:8771`, `:8772`) *before* unloading ML workers so back-to-back restarts recover in `<1s` with zero `Errno 48`.
- **Scoped REST**: `PATCH` is strictly scoped to `/api/projects/<id>`, draining bounded bodies (or closing oversized/chunked connections) on `405 Method Not Allowed` for HTTP/1.1 keep-alive safety.

### C. Headless `TrackerStore` & Zero-Bloat Consumer SDK
- **`src/runtime/tracker-store.ts`** + modular controllers under `src/runtime/controllers/` (`connection-controller.ts`, `projects-defaults-controller.ts`, `camera-source-controller.ts`, and dynamically imported `lab-benchmark-controller.ts`) decouple all runtime logic from React.
- **`src/react/provider.tsx` (~143 LOC)**: Thin `useSyncExternalStore(store.subscribe, store.getState, store.getServerState)` binding with:
  - Referentially stable SSR snapshot (`getServerState()`) for Next.js / React 19.
  - Frozen, referentially stable `useSpatialTrackerActions()` so action-only controls never re-render on 5Hz telemetry ticks.
  - Reversible `mount()` / `unmount()` safe under React 19 `<StrictMode>` that immediately cancels pending starts, stops late `getUserMedia` / private clip-recording streams, cancels late Phone-QR room polling, and aborts in-flight lazy Lab imports.
- **Lazy Lab split**: `LabBenchmarkController` + the ~2,000-line `abc-benchmark.ts` engine stay behind dynamic `import()`, splitting cleanly out of `@spatial-tracker/sdk/provider`, `/overlay`, and `/phone`.

### D. Single Source-of-Truth Cross-Language Manifest
- **`manifest/spatial-tracker-manifest.json`** and **`src/core/generated-manifest.ts`** are generated from unhydrated Python plugin definitions (`service/scripts/export_manifest.py`) for all built-in modalities, backend models, download keys, legacy aliases, capability support matrices, and `workerPool` assignments.
- **`make manifest-check`** instantiates `PerceptionRouter(worker_mode="inproc", hydrate_from_manifest=False)` so editing or deleting any model/capability in Python immediately fails CI until `make manifest-sync` is run.

---

## 3. Extension Playbook (How to Grow the Right Way)

### Adding a New Model
1. **Built-in backend model**:
   - Register a `ModelRunnerPlugin` in `service/router/builtin_plugins.py` (and add weight metadata to `service/scripts/fetch_models.py` if downloadable).
   - Declare its `dimensionSupport` capabilities in `service/scripts/export_manifest.py` (`CANONICAL_BACKEND_DIMENSION_SUPPORT`) and verify `classify_worker_pool()` maps it to the right pool (`ane`, `inproc-fast`, `worker-onnx`, or `worker-heavy`).
   - Run `make manifest-sync && make check`.
2. **External / experimental model (zero Hub edits)**:
   - Call `POST /api/registry/register` with `{ model: { id, modality, label, runtime: "external-push", ... } }` and push detections via `POST /api/frame`.

### Adding a New Category / Modality
1. **Built-in category**:
   - Add the ID to `MANIFEST_MODALITIES` (`service/scripts/export_manifest.py`), `ALL_MODALITIES` (`src/protocol.ts`), `BUILTIN_CATEGORIES` (`src/core/registry.ts`), and `BUILTIN_DIMENSIONS` (`src/core/dimensions.ts`).
   - Run `make manifest-sync && make check` (both TS and Python parity suites verify full alignment).
2. **Custom domain category (zero Hub edits)**:
   - Register `{ category: { id, name, group }, model: { ... } }` via `POST /api/registry/register`; results stream under `frame.customOutputs[categoryId]` over `:8771` WS.

### Adding a New ML Framework or Runtime
- **Never** import heavy/native ML libraries directly in the `:8770` Hub parent.
- Route frame-rate runtimes (ONNX, MediaPipe, TFLite, RTMLib) to `worker-onnx` (`realtime` pool) and large GPU/Metal/VLM/3D runtimes (MLX, PyTorch, diffusion) to `worker-heavy` (`heavy` pool).
- For any new direct RPC endpoint, always forward the parent-resolved `engineId` and `mirrorX` explicitly over IPC—never rely on child-local mutable routing defaults.
- If a future framework needs isolated dependencies (e.g., separate venv or native sidecar), add a dedicated pool in `MlWorkerSupervisor` and tag its `workerPool` in `export_manifest.py`.

### Adding Stacks, Gestures & Gym Experiments
- **Stacks & Gestures**: Add declarative definitions in `src/core/defaults-store.ts` and `src/core/registry.ts`. Keep `src/core/dimensions.ts`, `src/core/session-store.ts`, and `src/core/registry.ts` strictly pure (zero static imports of React, Gym scenarios, Canvas overlays, or `abc-benchmark.ts`).
- **Gym Experiments & Studio UI**: Keep all scenario plugins under `src/gym/scenarios/` and Studio UI under Studio-only components so lightweight consumer entrypoints pay **0 bytes**.
- **Footage-to-Insights QA & Model Selection**: Follow **[docs/FOOTAGE_EVAL_AND_INSIGHTS.md](./docs/FOOTAGE_EVAL_AND_INSIGHTS.md)** (`scripts/eval-footage.mjs` / `make eval-footage`) to benchmark candidate models and FSM changes against pixel-verified Dataset Vault clips before changing any default model or threshold.

### Connecting a New Consumer App
- **React / Next.js / Vite**: Import only `@spatial-tracker/sdk/provider` (`SpatialTrackerProvider`, `useSpatialTracker`, `useSpatialTrackerActions`) and `@spatial-tracker/sdk/overlay`. Pass a `SpatialProjectManifest` so per-project model overrides and gesture bindings isolate cleanly on the Hub (`GET/PATCH /api/projects/<id>`).
- **Non-React (Vue, Svelte, Electron, Node, Three.js)**: Instantiate headless `TrackerStore` directly from `@spatial-tracker/sdk/provider` (`store.mount()`, `store.subscribe()`, `store.getState()`, `store.actions`, `store.channel`).
- **Native / Python / Robotics**: Connect directly to `http://127.0.0.1:8770` + `ws://127.0.0.1:8771/?channel=frames|control|all` (or VMC OSC `:39539`).
- **QA from day one**: every consumer app gets QA studies (real footage, gold labels, graded runs, experiments): record with `@spatial-tracker/sdk/capture`, declare questions in `qa/<surface>.studies.json` and checks in `qa/<surface>.goal.json`. Checklist and templates: [docs/QA_STUDIES.md › Adding QA to a new project](./docs/QA_STUDIES.md#9-adding-qa-to-a-new-project).

---

## 4. Automated Guardrails

`make check` (and GitHub Actions CI on every PR and `main` push) enforces:

| Guardrail | Location | What It Prevents |
| --- | --- | --- |
| Manifest drift check | `make manifest-check` + `src/core/manifest-parity.test.ts` + `test_server.py` | Python/TS model, modality, pool, alias, or capability drift |
| AST bundle & domain isolation | `src/boundary.test.ts` | Static `import`, side-effect `import`, or `export ... from` leaking Studio/Lab/Three.js into `/provider`, `/overlay`, or `/phone`; any host-app imports |
| Store lifecycle & SSR stability | `src/runtime/tracker-store.test.tsx` | SSR `getServerState()` drift, action re-renders, late webcam/clip-recorder/phone-QR/lazy-Lab leaks after unmount |
| Control-plane contract | `src/runtime/hub-control-client.test.ts` + `test_server.py` | Legacy v0.1.0 hub silent fallback failures, updates preceding `hub.snapshot`, untrusted WS origins, `Errno 48` on `--replace` |
| Process isolation & extensibility | `service/tests/test_ml_supervisor.py` + `test_hub_extensibility.py` | Parent ONNX leaks, recycle cancelling replacement calls, lost crash counts on rapid respawn, dishonest fallback reporting, `PATCH` route leaks, multi-consumer cross-talk |
