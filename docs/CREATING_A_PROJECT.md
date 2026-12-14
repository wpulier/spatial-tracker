# Creating a New Spatial Tracker Project

Any independent web, desktop, or robotics repository can consume the Spatial Tracker Perception Hub (`:8770`) and `@spatial-tracker/sdk` with zero coupling back into `spatial-tracker`.

## 1. Spawn a Ready-to-Run Repo in One Command

```bash
# Vite + React 19 + Tailwind v4 starter (default)
node scripts/create-project.mjs my-app \
  --name "My App" \
  --categories hands,pose \
  --models hands=backend:apple-vision-hands,pose=backend:apple-vision-body3d \
  --register

# Or via Make:
make new-project NAME=my-app ARGS="--categories hands,pose --register"
```

Supported templates (`--template`):
- `vite-react` (default): Standalone Vite + React 19 + Tailwind v4 app using `@spatial-tracker/sdk/vite` (`spatialTrackerVitePlugin()`), auto-assigned port (`:5175+`), universal camera feeds, live 60 fps overlay, telemetry inspector, QA Studies capture/replay, and upstream proposal CLI.
- `nextjs-app`: Drop-in App Router manifest, single-home defaults JSON, QA stubs, and `AGENTS.md`.
- `headless-python`: Direct `:8770` HTTP + `:8771` WS consumer with `tracker_defaults.json` and auto-registration.

## 2. Standard Anatomy of Every Consumer Repo

```text
../<slug>/
  spatial-project.json              # Machine-readable project card (id, port, defaultsPath, qaDir, surfaces)
  AGENTS.md                         # Complete context playbook for developers & AI agents
  CLAUDE.md                         # Pointer to AGENTS.md
  src/
    tracker-project.defaults.json   # SINGLE source of truth for categories, model pins, params, calibration, bindings
    project-manifest.ts             # manifestFromDefaults() bridge
    App.tsx                         # Provider + TrackerServiceBadge(showCameraControls) + SpatialOverlayCanvas + capture
  qa/
    main.studies.json               # Starter QA Study definitions
    main.goal.json                  # Goal & simLiveCommand config
  tracker-proposals/                # Versioned upstream improvement packets submitted to spatial-tracker
  .local-data/tracker-footage -> ~/.spatial-tracker/datasets/projects/<slug>
```

## 3. Universal Camera Feeds (Zero Per-App Backend Routes)

Pass `useHubSignaling` to `<SpatialTrackerProvider />` and `showCameraControls` to `<TrackerServiceBadge />`:
- **Webcam**: Hybrid browser + local `:8770` backend inference.
- **Mac ANE**: Native 60 fps Swift Apple Vision camera pipeline with automatic 1-click backend model recovery (`useStackHealth`).
- **Blackmagic SRT**: Guided iPhone USB/Wi-Fi SRT capture (`<BlackmagicConnectCard />` exported from `@spatial-tracker/sdk/overlay`).
- **Phone QR WebRTC**: Hosted directly by `:8770` (`/api/camera-room` + `/studio/?mode=phone`), requiring zero per-app API routes (note: iOS Safari requires HTTPS for mobile `getUserMedia`).
- **Dataset Vault / `?simDataset=`**: `useSimDatasetReplay()` replays any Vault clip as if live and exposes `window.__spatialSim` for automated QA.

## 4. Local vs. Cloud SDK Linking

Every spawned repo includes:
- `npm run sdk:local` — links sibling `file:../spatial-tracker` for instant local iteration.
- `npm run sdk:github` — pins `github:wpulier/spatial-tracker#main` for CI, GitHub Actions, and Vercel deploys.

## 5. Deploying to the Web

To ship a project as a public website that runs entirely in the browser (no hub), follow **[DEPLOYING_A_PROJECT.md](./DEPLOYING_A_PROJECT.md)**: the two-runtime switch, which categories can run on-device, self-hosted model files, hub-only UI to hide, and the Cloudflare recipe.
