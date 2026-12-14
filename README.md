# Spatial Tracker (`@spatial-tracker/sdk` + Local Perception Hub `:8770`)

Standalone, domain-agnostic real-time spatial perception Hub and portable TypeScript/React SDK powering any independent web, desktop, or robotics application — hand & 3D finger tracking, face/52-blendshapes/eye gaze, whole-body 3D mocap, monocular metric depth, hair-alpha matting, open-vocab objects, audio/STT, and ultra-low-latency Blackmagic SRT camera ingest.

See **[ARCHITECTURE.md](./ARCHITECTURE.md)** for the full system topology, process-isolation model, and step-by-step extension playbook (adding models, categories, frameworks, stacks, and apps), and **[docs/FOOTAGE_EVAL_AND_INSIGHTS.md](./docs/FOOTAGE_EVAL_AND_INSIGHTS.md)** for the footage-driven evaluation, 4-layer diagnostics, and model-selection QA workflow. To ship a project as a public, fully on-device website, see **[docs/DEPLOYING_A_PROJECT.md](./docs/DEPLOYING_A_PROJECT.md)**.

- **Local Perception Hub (`service/` on `:8770`)**:
  - Hosts the standalone **Spatial Tracker Studio** directly at `http://127.0.0.1:8770/studio/` (`Gym`, `Sandbox`, `Compare`, `Defaults`, `Powering`).
  - Persists machine-wide defaults and per-project overrides in `~/.spatial-tracker/` (`tracker-defaults.json`, `tracker-projects.json`), independent of any project folder.
  - Keeps the `:8770` Hub parent lightweight (~40–65 MB RAM) by isolating heavy ML runtimes into split multiplexed subprocess pools (`realtime` for ONNX/MediaPipe/RTMLib/RVM/YOLOE/Silero/Zero-DCE++/YAMNet and `heavy` for MLX VLMs/STT/Grounding & PyTorch MPS) alongside the native macOS **Apple Vision ANE** worker (`service/native/`) and Blackmagic SRT ingest (`UDP :9720`, XML `:8772`, VMC OSC `:39539`).
  - Pushes live project, default, and Blackmagic status updates over `:8771/?channel=control` WebSocket (origin-guarded, `hub.snapshot`-first) with automatic `/api/events` SSE fallback.
- **Canonical Cross-Language Manifest (`manifest/`)**:
  - Single source of truth (`manifest/spatial-tracker-manifest.json` + generated `src/core/generated-manifest.ts`) unifying Python plugins, worker pool routing, download keys, and TypeScript capabilities (`make manifest-sync` / `make manifest-check`).
- **Portable, Zero-Bloat SDK (`@spatial-tracker/sdk`)**:
  - Backed by a headless, zero-React `TrackerStore` (`src/runtime/tracker-store.ts`) + thin SSR-safe React 19 `useSyncExternalStore` provider (~143 LOC) with lazy-loaded Lab/Benchmark code (`LabBenchmarkController`).
  - Lightweight subpath entrypoints guarded by a TypeScript AST transitive bundle check (`src/boundary.test.ts`):
    - `@spatial-tracker/sdk/provider` — `<SpatialTrackerProvider />`, `useSpatialTracker()`, `useSpatialTrackerActions()`, headless `TrackerStore`, `SpatialProjectManifest`, frame channel & kinematics.
    - `@spatial-tracker/sdk/overlay` — `<TrackerServiceBadge />`, `<ProjectGestureBar />`, `<SpatialOverlayCanvas />`, `<HandOrthoTriViewCanvas />`, `<ActiveGesturePill />`.
    - `@spatial-tracker/sdk/phone` — `<SpatialTrackerPhoneSender />` (WebRTC mobile camera sender).
    - `@spatial-tracker/sdk/avatar` — `<AvatarMirror3DStage />` (optional Three.js / VRM stage).
    - `@spatial-tracker/sdk/capture` — `useSessionRecorder`, `fetchStudies`, `addFootageToStudy`: record QA footage into a study from inside the app ([docs/QA_STUDIES.md](./docs/QA_STUDIES.md)).
  - **Graceful Online / Offline Awareness**: Automatically uses local ANE/CoreML/MLX/Blackmagic when `:8770` is live, and falls back seamlessly to on-device browser MediaPipe/WebGPU when offline.

---

## Quick Start (Local Hub + Studio)

```bash
# 1. Start the Perception Router + Studio (zero-install base mode, or full SOTA after setup-all)
make

# Open Studio in Chrome:
# http://127.0.0.1:8770/studio/

# Optional: full macOS Apple Vision ANE + Python SOTA models + Studio bundle
make setup-all
```

---

## Consuming `@spatial-tracker/sdk` in Any Project

Install directly from GitHub (works in local dev, GitHub Actions, and Vercel with zero tokens):

```bash
npm install github:wpulier/spatial-tracker#main
```

Or link locally during simultaneous SDK + app development:

```json
{
  "dependencies": {
    "@spatial-tracker/sdk": "file:../spatial-tracker"
  }
}
```

### 1. Register your app with `<SpatialTrackerProvider>`

```tsx
import {
  SpatialTrackerProvider,
  type SpatialProjectManifest,
} from "@spatial-tracker/sdk/provider";

const MY_PROJECT: SpatialProjectManifest = {
  id: "my-app",
  name: "My App",
  description: "Real-time hand tracking workspace",
  launchPath: "/",
  categories: ["hands"],
};

export function Root({ children }: { children: React.ReactNode }) {
  return (
    <SpatialTrackerProvider project={MY_PROJECT}>
      {children}
    </SpatialTrackerProvider>
  );
}
```

### 2. Show live online/offline status & subscribe at 30–60 fps

```tsx
import { useEffect } from "react";
import {
  useSpatialTracker,
  useSpatialTrackerActions,
} from "@spatial-tracker/sdk/provider";
import { TrackerServiceBadge } from "@spatial-tracker/sdk/overlay";

export function Workspace() {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions(); // Referentially stable; never re-renders on telemetry ticks

  useEffect(() => {
    return tracker.channel.subscribe((frame) => {
      // Zero-re-render 30–60 fps perception stream (frame.hands, frame.face, frame.pose, ...)
    });
  }, [tracker.channel]);

  return (
    <header>
      <TrackerServiceBadge projectId="my-app" theme="light" minimal />
      <button type="button" onClick={() => void actions.smartStart()}>
        Start
      </button>
    </header>
  );
}
```

### 3. Headless (Non-React) Usage

```ts
import { TrackerStore } from "@spatial-tracker/sdk/provider";

const store = new TrackerStore({ project: MY_PROJECT });
store.mount();
const unsub = store.channel.subscribe((frame) => {
  /* handle 30-60 fps SpatialFrame */
});
```

### 4. Tailwind CSS v4 Scanning

Add `@source` in your app's CSS so Tailwind compiles utility classes used by SDK components:

```css
@import "tailwindcss";
@source "../node_modules/@spatial-tracker/sdk/src";
```

---

## Verification & Maintenance

```bash
make check          # Manifest drift + tsc --noEmit + Vitest (incl. AST bundle guard) + Studio build + Python tests
make eval-footage DATASET=/path/to/dataset  # Full-stack footage replay, 4-layer diagnostics & plateau sweep
make manifest-sync  # Regenerate manifest/spatial-tracker-manifest.json & src/core/generated-manifest.ts
make audit          # Hardware contract audit across all local backend models
make stress         # Live HTTP/1.1 parity + 3-lane contention + --replace recovery benchmark
```
