# Spatial Tracker (`@spatial-tracker/sdk` + Local Perception Hub `:8770`)

Standalone, domain-agnostic real-time spatial perception hub and React/TypeScript SDK powering any independent web application — hand & 3D finger tracking, face/blendshapes/eye gaze, whole-body 3D mocap, monocular metric depth, segmentation, edges & lines, and Blackmagic SRT camera ingest.

- **Local Perception Hub (`service/` on `:8770`)**:
  - Hosts the standalone **Spatial Tracker Studio** directly at `http://127.0.0.1:8770/studio/` (`Gym`, `Sandbox`, `Compare`, `Defaults`, `Powering`).
  - Persists machine-wide defaults and connected projects in `~/.spatial-tracker/` (`tracker-defaults.json`, `tracker-projects.json`), independent of any project folder.
  - Runs macOS native **Apple Vision ANE** (`VNDetectHumanBodyPose3DRequest`, `VNDetectHumanHandPoseRequest`, Face, 4-Person Segmentation), Python **ONNX CoreML / MLX / OpenCV** SOTA plugins, and isolated Blackmagic SRT ingest (`UDP :9720`, XML `:8772`).
  - Streams live project/model/gesture updates over control-plane SSE (`GET /api/events`) so downstream apps reflect changes immediately on the next frame.
- **Portable SDK (`@spatial-tracker/sdk`)**:
  - Lightweight subpath entrypoints so apps only bundle what they use:
    - `@spatial-tracker/sdk/provider` — `<SpatialTrackerProvider />`, `useSpatialTracker()`, `SpatialProjectManifest`, frame channel & kinematics.
    - `@spatial-tracker/sdk/overlay` — `<TrackerServiceBadge />`, `<ProjectGestureBar />`, `<SpatialOverlayCanvas />`, `<HandOrthoTriViewCanvas />`, `<ActiveGesturePill />`.
    - `@spatial-tracker/sdk/phone` — `<SpatialTrackerPhoneSender />` (WebRTC mobile camera sender).
    - `@spatial-tracker/sdk/avatar` — `<AvatarMirror3DStage />` (optional Three.js / VRM stage).
  - **Graceful Online / Offline Awareness**: When `http://127.0.0.1:8770` is live, apps automatically use local ANE/CoreML/Blackmagic quality and sync with `~/.spatial-tracker/`. When `:8770` is offline (e.g. deployed on Vercel or without the local hub running), apps seamlessly run on-device in the browser via MediaPipe/WebGPU and surface a calm `"On-Device"` / `"Not Live"` status pill.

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
import { useSpatialTracker } from "@spatial-tracker/sdk/provider";
import { TrackerServiceBadge } from "@spatial-tracker/sdk/overlay";

export function Workspace() {
  const tracker = useSpatialTracker();

  useEffect(() => {
    return tracker.channel.subscribe((frame) => {
      // Zero-re-render 30–60 fps perception stream (frame.hands, frame.face, frame.pose, ...)
    });
  }, [tracker.channel]);

  return (
    <header>
      <TrackerServiceBadge projectId="my-app" theme="light" minimal />
    </header>
  );
}
```

### 3. Tailwind CSS v4 scanning

Add `@source` in your app's CSS so Tailwind compiles utility classes used by SDK components:

```css
@import "tailwindcss";
@source "../node_modules/@spatial-tracker/sdk/src";
```

---

## Verification

```bash
make check
```
