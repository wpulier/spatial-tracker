#!/usr/bin/env node
/**
 * Generalized Spatial Tracker Project Spawner (`make new-project` / `npm run new-project`).
 *
 * Scaffolds a standalone, independent consumer repo wired to `@spatial-tracker/sdk` and the
 * `:8770` Spatial Perception Hub with:
 * - Single-home `src/tracker-project.defaults.json` + `manifestFromDefaults()`
 * - Zero-boilerplate Vite config via `@spatial-tracker/sdk/vite`
 * - Universal camera feeds (Webcam, Mac ANE 60fps, Blackmagic SRT, Phone QR WebRTC, Vault/?simDataset=)
 * - Live 60fps overlay + typed `SpatialFrame` telemetry inspector for declared modalities
 * - In-app QA Studies capture (`@spatial-tracker/sdk/capture`) + `qa/` config + vault symlink
 * - Upstream improvement workflow (`npm run tracker:propose`) keeping repos strictly decoupled
 * - Complete `AGENTS.md` + `CLAUDE.md` handoff manual for dedicated app developers
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRACKER_REPO_ROOT = path.resolve(__dirname, "..");

const VALID_TEMPLATES = ["vite-react", "nextjs-app", "headless-python"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

const PROJECT_BLUEPRINTS = {
  "hand-ui-cursor": {
    categories: ["hands"],
    models: { hands: "browser:mediapipe-hands" },
    productionModels: { hands: "browser:mediapipe-hands" },
    actions: ["aim", "select", "pan", "zoom"],
    optionalSubpaths: [],
  },
  "tabletop-zones": {
    categories: ["hands", "objects"],
    models: { hands: "backend:apple-vision-hands", objects: "backend:yoloe-26" },
    productionModels: { hands: "browser:mediapipe-hands", objects: null },
    actions: [],
    optionalSubpaths: [],
    recipe: {
      version: 1,
      zones: [
        {
          id: "work-zone",
          label: "Work Zone",
          kind: "polygon-2d",
          points: [
            { x: 0.25, y: 0.35 },
            { x: 0.75, y: 0.35 },
            { x: 0.75, y: 0.8 },
            { x: 0.25, y: 0.8 },
          ],
          targets: ["hand-index", "hand-palm"],
          color: "#34d399",
        },
        {
          id: "entry-line",
          label: "Entry Tripwire",
          kind: "line-2d",
          a: { x: 0.2, y: 0.3 },
          b: { x: 0.8, y: 0.3 },
          direction: "both",
          targets: ["hand-index"],
          cooldownMs: 350,
          color: "#38bdf8",
        },
      ],
      signalChains: [
        {
          outputChannel: "recipe.workzone.presence",
          sourceChannel: "zone.work-zone.inside",
          operators: [{ type: "lag", attackSec: 0.08, releaseSec: 0.35 }, { type: "clamp", min: 0, max: 1 }],
        },
      ],
      routerGates: [
        {
          id: "wake-objects-in-zone",
          label: "Wake Objects in Work Zone",
          when: { kind: "zone", zoneId: "work-zone", trigger: "inside" },
          then: { enableModalities: ["objects"], keepAliveMs: 3000, cooldownMs: 2000 },
        },
      ],
    },
  },
  "relight-depth-ar": {
    categories: ["hands", "depth", "segmentation"],
    models: {
      hands: "browser:mediapipe-hands",
      depth: "backend:da2-coreml",
      segmentation: "backend:apple-vision-seg",
    },
    productionModels: {
      hands: "browser:mediapipe-hands",
      depth: "browser:depth-anything-webgpu",
      segmentation: "browser:rmbg-webgpu",
    },
    actions: ["aim"],
    optionalSubpaths: ["/gpu"],
  },
  "flow-reactive-gpu": {
    categories: ["motion", "hands"],
    models: { motion: "backend:apple-vision-flow", hands: "browser:mediapipe-hands" },
    productionModels: { hands: "browser:mediapipe-hands", motion: null },
    actions: [],
    optionalSubpaths: ["/gpu"],
  },
  "avatar-mirror-3d": {
    categories: ["pose", "hands", "face"],
    models: {
      pose: "backend:apple-vision-body3d",
      hands: "browser:mediapipe-hands",
      face: "browser:mediapipe-face",
    },
    productionModels: {
      pose: "browser:mediapipe-holistic",
      hands: "browser:mediapipe-hands",
      face: "browser:mediapipe-face",
    },
    actions: [],
    optionalSubpaths: ["/avatar"],
  },
  "projector-multiwall": {
    categories: ["hands", "pose", "geometry"],
    models: {
      hands: "backend:apple-vision-hands",
      pose: "backend:apple-vision-body3d",
      geometry: "backend:elsed-lines",
    },
    productionModels: {
      hands: "browser:mediapipe-hands",
      pose: "browser:mediapipe-holistic",
      geometry: null,
    },
    actions: [],
    optionalSubpaths: ["/gpu"],
    coordinateGraph: {
      version: 1,
      rigId: "default",
      projectId: null,
      calibratedAtMs: 0,
      source: "manual",
      cameraOriginM: { x: 0, y: 1.35, z: 2.2 },
      cameraIntrinsics: { fxNorm: 1.05, fyNorm: 1.86, cxNorm: 0.5, cyNorm: 0.5, k1: 0, k2: 0 },
      floorPlane: { normal: { x: 0, y: 1, z: 0 }, yOffsetM: 0 },
      stageBoxM: { minX: -1.6, maxX: 1.6, minZ: 0.4, maxZ: 4.0 },
      primarySurfaceId: "wall-main",
      surfaces: {
        "wall-main": {
          id: "wall-main",
          label: "Main Wall",
          kind: "wall",
          originM: { x: 0, y: 1.35, z: 0 },
          normal: { x: 0, y: 0, z: 1 },
          rightAxis: { x: 1, y: 0, z: 0 },
          upAxis: { x: 0, y: 1, z: 0 },
          widthM: 2.6,
          heightM: 1.46,
          displayHomography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
      },
      mirrorMode: true,
    },
    recipe: {
      version: 1,
      zones: [
        {
          id: "wall-touch-slab",
          label: "Wall Touch Slab",
          kind: "surface-3d",
          surfaceId: "wall-main",
          minDistM: 0,
          maxDistM: 0.3,
          targets: ["hand-index", "hand-palm"],
          color: "#a78bfa",
        },
      ],
      signalChains: [],
      routerGates: [],
    },
  },
  "custom-recipe": {
    categories: ["hands"],
    models: { hands: "browser:mediapipe-hands" },
    productionModels: { hands: "browser:mediapipe-hands" },
    actions: [],
    optionalSubpaths: [],
  },
};

function parseProductionModelsFlag(raw) {
  const out = {};
  if (!raw) return out;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (v === null) out[k] = null;
      else if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return out;
  }
  if (typeof raw !== "string") return out;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const cat = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!cat) continue;
    out[cat] = val === "null" || val === "off" || val === "none" ? null : val;
  }
  return out;
}

function parseRecipeJsonOption(raw) {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const abs = path.resolve(trimmed);
  if (fs.existsSync(abs)) {
    return JSON.parse(fs.readFileSync(abs, "utf8"));
  }
  throw new Error(`Recipe JSON file not found: ${trimmed}`);
}

const VALUE_FLAGS = new Set([
  "slug",
  "name",
  "description",
  "template",
  "blueprint",
  "recipe-json",
  "production-models",
  "runtime-mode",
  "dir",
  "port",
  "categories",
  "models",
  "actions",
  "sdk",
  "hub-url",
]);

function escapeHtmlText(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const eq = key.indexOf("=");
    if (eq > 0) {
      flags[key.slice(0, eq)] = key.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (VALUE_FLAGS.has(key)) {
      if (next !== undefined) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = "";
      }
      continue;
    }
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { flags, positional };
}

function titleFromSlug(slug) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

function parseModelsFlag(raw) {
  const out = {};
  if (!raw || typeof raw !== "string") return out;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const cat = trimmed.slice(0, eq).trim();
    const modelId = trimmed.slice(eq + 1).trim();
    if (cat && modelId) out[cat] = modelId;
  }
  return out;
}

function pickNextFreePort(workspaceParent, explicitPort) {
  if (explicitPort) return Number(explicitPort);
  const used = new Set([3000, 5173, 5174, 8770, 8771, 8772, 8775]);

  // Scan ~/.spatial-tracker/tracker-projects.json
  try {
    const projectsPath = path.join(os.homedir(), ".spatial-tracker", "tracker-projects.json");
    if (fs.existsSync(projectsPath)) {
      const data = JSON.parse(fs.readFileSync(projectsPath, "utf8"));
      for (const proj of data.projects || []) {
        if (typeof proj?.url === "string") {
          const m = proj.url.match(/:(\d{4,5})/);
          if (m) used.add(Number(m[1]));
        }
      }
    }
  } catch {
    // ignore unreadable registry
  }

  // Scan sibling projects' spatial-project.json
  try {
    if (fs.existsSync(workspaceParent)) {
      for (const entry of fs.readdirSync(workspaceParent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const cardPath = path.join(workspaceParent, entry.name, "spatial-project.json");
        if (fs.existsSync(cardPath)) {
          const card = JSON.parse(fs.readFileSync(cardPath, "utf8"));
          if (typeof card.port === "number") used.add(card.port);
        }
      }
    }
  } catch {
    // ignore scan errors
  }

  let candidate = 5175;
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

function resolveSdkSpec(sdkFlag, targetDir) {
  if (!sdkFlag || sdkFlag === "local") {
    const rel = path.relative(targetDir, TRACKER_REPO_ROOT).split(path.sep).join("/");
    return `file:${rel.startsWith(".") ? rel : `./${rel}`}`;
  }
  if (sdkFlag === "github") {
    return "github:wpulier/spatial-tracker#main";
  }
  return sdkFlag;
}

function writeFileSafe(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function buildDefaultsJson(cfg) {
  const doc = {
    schemaVersion: "1.0",
    id: `${cfg.id}-defaults`,
    label: `${cfg.name} project defaults`,
    projectId: cfg.id,
    categories: cfg.categories,
    modelOverrides: cfg.models,
    ...(cfg.productionModels && Object.keys(cfg.productionModels).length > 0
      ? { productionModels: cfg.productionModels }
      : {}),
    modelParamOverrides: {},
    actions: cfg.actions,
    actionBindings: {},
    activeStackId: null,
    interactionConfig: {
      bimanualGraceMs: 120,
      restZoneBottomY: 0.92,
      requirePalmFacing: false,
    },
    calibrationOverrides: {
      kinematicFilter: "one-euro",
      minCutoffHz: 1.6,
      betaSpeed: 0.12,
      deadzone: 0.04,
      pinchThreshold: 0.055,
      operatorLockMode: "auto-active",
      maxSubjects: 4,
    },
    ...(cfg.coordinateGraph ? { coordinateGraph: cfg.coordinateGraph } : {}),
    ...(cfg.recipe ? { recipe: cfg.recipe } : {}),
  };
  return doc;
}

function buildStudiesJson(cfg) {
  const studyId = `${cfg.categories.slice(0, 2).join("-")}-baseline`;
  const isGestureApp = cfg.actions.length > 0;

  if (isGestureApp) {
    return {
      projectId: cfg.id,
      surface: "main",
      about:
        "QA studies for this screen (spatial-tracker docs/QA_STUDIES.md). Starting definitions only; footage, experiments and insights live in the tracker vault. `npm run qa:studies` syncs this file to the hub.",
      studies: [
        {
          id: studyId,
          title: `${cfg.name} — ${cfg.categories.join(" + ")} gesture baseline`,
          question: `Do deliberate actions (${cfg.actions.join(", ")}) land cleanly without phantom triggers for ${cfg.name}?`,
          success: "Deliberate actions register promptly with zero phantom triggers on gold clips.",
          scorer: "gesture-events",
          labels: {
            mode: "event_windows",
            kinds: ["select", "dismiss", "negative_select", "negative_dismiss"],
            howTo:
              "Mark start/end windows from the original camera video only (never from overlay or live trace).",
          },
          approaches: [
            { label: "Current defaults (src/tracker-project.defaults.json)", change: "none" },
            { label: "Swap primary model", change: "swap-model" },
            { label: "Tune thresholds/filter", change: "settings" },
          ],
          requests: [
            {
              ask: `45 s: perform deliberate ${cfg.actions.join(", ")} gestures with clear pauses and near-misses.`,
              why: "Establishes the first gold benchmark clip before tuning models or parameters.",
              expectedCounts: { select: 6, dismiss: 4, negative_select: 0, negative_dismiss: 0 },
            },
          ],
        },
      ],
    };
  }

  return {
    projectId: cfg.id,
    surface: "main",
    about:
      "QA studies for this screen (spatial-tracker docs/QA_STUDIES.md). Starting definitions only; footage, experiments and insights live in the tracker vault. `npm run qa:studies` syncs this file to the hub.",
    studies: [
      {
        id: studyId,
        title: `${cfg.name} — ${cfg.categories.join(" + ")} stability baseline`,
        question: `Does the active ${cfg.categories.join(" + ")} stack track continuously with low jitter and zero phantom hands across real footage for ${cfg.name}?`,
        success: "High tracking coverage (>=95%), low hold jitter, and zero phantom hands on gold clips.",
        scorer: "hold-stability",
        labels: {
          mode: "event_windows",
          kinds: ["hold_still", "hand_moving", "no_hand"],
          howTo:
            "Mark hold_still, hand_moving, and no_hand windows from the original camera video only (never from overlay or live trace).",
        },
        approaches: [
          { label: "Current defaults (src/tracker-project.defaults.json)", change: "none" },
          { label: "Swap hands / pose model", change: "swap-model" },
          { label: "Tune kinematic filter", change: "settings" },
        ],
        requests: [
          {
            ask: `30 s: hold hands steady for 10 s, perform natural ${cfg.categories.join(" + ")} motions for 12 s, then leave frame for 8 s.`,
            why: "Measures coverage, stability/jitter, and phantom detections before tuning.",
            expectedCounts: { hold_still: 1, hand_moving: 1, no_hand: 1 },
          },
        ],
      },
    ],
  };
}

function buildGoalJson(cfg) {
  const isGestureApp = cfg.actions.length > 0;
  const tunables = {
    "calibrationOverrides.minCutoffHz": { values: [1.0, 1.6, 2.4] },
    "calibrationOverrides.betaSpeed": { values: [0.06, 0.12, 0.22] },
  };
  if (cfg.categories.includes("hands")) {
    tunables["modelOverrides.hands"] = {
      values: ["browser:mediapipe-hands", "backend:mediapipe-hands", "backend:apple-vision-hands"],
    };
  }
  if (cfg.categories.includes("pose")) {
    tunables["modelOverrides.pose"] = {
      values: ["backend:apple-vision-body3d", "backend:rtmw3d", "browser:mediapipe-holistic"],
    };
  }

  return {
    schemaVersion: "1.1",
    projectId: cfg.id,
    scorerVersion: "2.0.0",
    description: `Quality gate for ${cfg.name} (${cfg.categories.join(" + ")}). Recalibrate targets after first gold footage.`,
    baselineRecipe: `../${cfg.defaultsPath}`,
    replay: {
      profile: "default",
      fullStack: false,
      tasks: cfg.categories,
    },
    trainDatasets: [],
    holdoutDatasets: [],
    hardChecks: isGestureApp
      ? [
          {
            id: "zero_phantom_selects",
            label: "Zero phantom selects",
            metric: "phantomSelects",
            op: "<=",
            target: 0,
            requiresCoverage: "negative_select",
            minRegressionMargin: 0,
          },
        ]
      : [
          {
            id: "hold_coverage",
            label: "Tracking holds >= 90% of hold_still frames",
            metric: "holdCoveragePct",
            op: ">=",
            target: 90,
            minRegressionMargin: 0,
          },
          {
            id: "zero_phantom_hands",
            label: "Zero phantom hands on empty frames",
            metric: "phantomHandFrames",
            op: "<=",
            target: 0,
            minRegressionMargin: 0,
          },
        ],
    hypothesisMetrics: isGestureApp
      ? {
          selectMisses: { direction: "lower", minGain: 1, requiresCoverage: ["positive_select"] },
          phantomSelects: { direction: "lower", minGain: 1, requiresCoverage: ["negative_select"] },
        }
      : {
          holdCoveragePct: { direction: "higher", minGain: 1 },
          holdJitterMilli: { direction: "lower", minGain: 0.5 },
        },
    tunables,
    sweep: { mode: "one-at-a-time", maxCandidates: 40 },
  };
}

function buildAgentsMd(cfg) {
  const catList = cfg.categories.map((c) => `\`${c}\``).join(", ");
  const hasHands = cfg.categories.includes("hands");
  const hasPose = cfg.categories.includes("pose");

  return `# AGENTS.md — Developer & AI Agent Playbook for \`${cfg.name}\` (\`${cfg.id}\`)

Welcome! \`${cfg.name}\` is a standalone, independent repository powered by **Spatial Tracker** (\`@spatial-tracker/sdk\` + Local Perception Hub on \`http://127.0.0.1:8770\`).

This starter gives you verified camera feeds, live multi-model perception (${catList}), Studio \`Powering\` registration, QA Studies capture/replay, and a decoupled upstream contribution workflow — leaving the final application UX & product design completely yours to build.

---

## 1. Quick Start

\`\`\`bash
# 1. Make sure Spatial Tracker Hub (:8770) is running (in sibling ../spatial-tracker):
#    cd ../spatial-tracker && make
#    (Optional: this app also runs offline with on-device browser MediaPipe fallback!)

# 2. Run ${cfg.name} locally on http://127.0.0.1:${cfg.port}
npm install
npm run dev

# 3. Verify tests & production build before any commit/PR
npm test && npm run build
\`\`\`

- **App URL**: \`http://127.0.0.1:${cfg.port}/\`
- **Tracker Studio Powering Page**: \`http://127.0.0.1:8770/studio/?tab=powering&project=${cfg.id}\`
- **Project Descriptor**: [spatial-project.json](./spatial-project.json)
- **Single-Home Tracker Defaults**: [src/tracker-project.defaults.json](./src/tracker-project.defaults.json)

---

## 2. How \`${cfg.name}\` Consumes Spatial Tracker

### Architecture Contract
1. **Single-Home Defaults (\`src/tracker-project.defaults.json\`)**:
   - All declared modalities (\`categories\`), pinned models (\`modelOverrides\`), serving params (\`modelParamOverrides\`), calibration (\`calibrationOverrides\`), and gesture actions (\`actions\` / \`actionBindings\`) live here.
   - [src/project-manifest.ts](./src/project-manifest.ts) builds \`SpatialProjectManifest\` via \`manifestFromDefaults()\` so both the runtime and QA promotion (\`--promote-run\`) stay 100% in sync.
   - Omitting a category from \`modelOverrides\` lets \`${cfg.id}\` inherit **Tracker Global Defaults** automatically; pinning a category isolates \`${cfg.id}\` cleanly from every other app.
2. **Zero-Re-Render 60 fps Stream (\`tracker.channel.subscribe\`)**:
   - Subscribe inside \`useEffect\` to \`tracker.channel.subscribe((frame) => { ... })\` for real-time game loops, physics, or canvas rendering without React re-renders.
   - Use \`useSpatialTrackerActions()\` for buttons/controls (referentially stable, never re-renders on 5 Hz telemetry ticks).
   - Use \`useStackHealth()\` for live per-modality model state, latency, and Mac ANE mismatch recovery.
   - Use \`useSimDatasetReplay()\` so visiting \`http://127.0.0.1:${cfg.port}/?simDataset=<clipId>\` replays any Dataset Vault clip "as if live" and populates \`window.__spatialSim\`.

### Active Starting Modalities (${catList})
${hasHands ? `- **Hands (\`frame.hands: SpatialHand[]\`)**:
  - Per hand: \`id\`, \`handedness\` (\`"Left" | "Right" | "Unknown"\`), \`score\`, \`landmarks\` (21 viewport pts \`0..1\`), \`worldLandmarks\` (metric 3D meters relative to wrist when backed by MediaPipe 3D), \`palmCenter\`, \`indexTip\`, \`pinchDistance\`, \`pinchDistances\` (all 4 fingers), \`openness\` (\`0..1\`), \`wristRollDeg\`, \`fingerFlexionDeg\`, \`semanticGesture\`.
  - Ready models: \`browser:mediapipe-hands\` (default — metric 3D \`worldLandmarks\`, zero-hop 60 Hz WebGPU/WASM), \`backend:mediapipe-hands\` (Python MediaPipe 21-pt 3D), \`backend:apple-vision-hands\` (macOS ANE 60 Hz, up to 6 hands).
` : ""}${hasPose ? `- **3D MOCAP / Body Pose (\`frame.pose: SpatialPose | null\` & \`frame.poses: SpatialPose[]\`)**:
  - Fields: \`rigFormat\`, \`landmarks\` (viewport 2D/2.5D), \`worldLandmarks\` (metric 3D joints in meters), \`rootMeters\` (\`{x, y, z}\`), \`bodyHeightM\`, \`cameraOriginMatrix\` (4x4), \`jointAnglesDeg\` (\`leftElbow\`, \`rightElbow\`, \`leftShoulder\`, \`rightShoulder\`, \`leftKnee\`, \`rightKnee\`, \`spineTilt\`), \`localQuats\`, \`boneQuats\`, \`footContact\` (\`{left, right}\`), \`postureMetrics\`.
  - Ready local Mac models: \`backend:apple-vision-body3d\` (ANE metric 3D meters), \`backend:apple-vision-body2d\` (ANE multi-person 19-pt), \`backend:rtmw3d\` (133-pt whole-body + hands + feet in one pass!), \`backend:rtmo\` (multi-person crowd), \`backend:arkit-vmc-body\` (UDP \`:39539\` 60 Hz ARKit/VMC), offline fallback \`browser:mediapipe-holistic\`.
  - **Optional 3D VRM Avatar / Rig Solver**: If you want a Three.js 3D mannequin stage later, install \`three\` + \`@pixiv/three-vrm\` and import \`AvatarMirror3DStage\` / \`solveAvatarPose\` from \`@spatial-tracker/sdk/avatar\` (our \`spatialTrackerVitePlugin()\` automatically stops stubbing \`three\` the moment you install it!).
` : ""}- **Adding More Modalities Anytime (20 Built-In)**:
  - Add any of \`hands\`, \`pose\`, \`face\`, \`depth\`, \`motion\`, \`objects\`, \`subjects\`, \`segmentation\`, \`pointTrack\`, \`geometry\`, \`audio\`, \`acoustic\`, \`affect\`, \`biometrics\`, \`optics\`, \`grounding\`, \`scene3d\`, \`semantics\`, \`preprocess\`, \`wildlifeDocs\` to \`categories\` in \`src/tracker-project.defaults.json\`.
  - Example: To track a thrown physical ball alongside hands + MOCAP, add \`"objects"\` (e.g. \`backend:yoloe-26\` / \`backend:yolo26\` / \`backend:apriltag-aruco\`), \`"motion"\` (\`backend:opencv-flow-lk\`), or \`"pointTrack"\`!

---

## 3. Camera Feeds (All 5 Ready Out of the Box)

Open the **Tracker** badge in the top bar (\`<TrackerServiceBadge showCameraControls />\`) to switch feeds live:
1. **Webcam**: Mac webcam + hybrid browser/Mac Hub inference.
2. **Mac ANE**: Native 60 fps Swift Apple Vision camera pipeline on \`:8770\` (auto-flags any \`browser:*\` lane with a 1-click **Use Mac** fix).
3. **Blackmagic SRT**: Ultra-low-latency iPhone camera over USB or Wi-Fi (\`:9720\` UDP -> \`:8770/api/video.mjpeg\`) with built-in QR profile setup & diagnostics. **Recommended iPhone feed on local HTTP.**
4. **Phone QR WebRTC**: Hub-hosted signaling (\`:8770/api/camera-room\` + \`:8770/studio/?mode=phone\`) — zero backend routes needed in this repo (note: iOS Safari requires HTTPS/Tailscale for browser \`getUserMedia\`).
5. **Vault / Sample Clip**: Replay Dataset Vault clips directly from the camera menu or via \`http://127.0.0.1:${cfg.port}/?simDataset=<clipId>&loop=0\`.

---

## 4. QA Studies, Readouts & Data-Driven Tuning

- Study definitions: [qa/main.studies.json](./qa/main.studies.json) · Goal config: [qa/main.goal.json](./qa/main.goal.json)
- Vault symlink: \`.local-data/tracker-footage\` -> \`~/.spatial-tracker/datasets/projects/${cfg.id}\` (git-ignored; safe across \`git clean\`).
- Click **Record Clip** in the header (\`useSessionRecorder\` from \`@spatial-tracker/sdk/capture\`) to capture synchronized raw camera video + overlay video + \`live_trace.jsonl\` + metadata straight to the Hub vault.
- **Per-Frame App Readouts (\`createReadout\`)**: As you design ${cfg.name}'s own kinematics/rules (e.g., throw detection, release readiness, posture checks), push live verdicts with \`createReadout({ id: "${cfg.id}" })\` from \`@spatial-tracker/sdk/capture\` (template: \`../spatial-tracker/docs/templates/qa/readout.example.ts\`). One call gives you \`?readout=${cfg.id}\` live console diagnostics, automatic live-trace recording, and automated grading via \`score-clip.mjs --scorer readout\`.
- Read \`../spatial-tracker/docs/QA_STUDIES.md\` before labeling footage or reporting scores (gold labels always come from the original video only).

---

## 5. Improving Spatial Tracker Without Coupling Repos (Strict Separation!)

**Hard rule:** \`${cfg.name}\` and \`spatial-tracker\` are **strictly separate repositories**. Never silently edit \`../spatial-tracker\` inside a \`${cfg.name}\` feature or leak \`${cfg.id}\`-specific logic into the SDK.

When you discover something that should make Spatial Tracker better for *every* project:

### A. Prototype Immediately With Zero Tracker Edits
- **Better configs / serving params**: Tune in \`src/tracker-project.defaults.json\` and prove on QA footage.
- **Brand-new model not yet in Tracker**: Prototype right inside this repo (e.g. \`experimental-models/\`) and push detections into \`:8770\` at runtime via \`POST http://127.0.0.1:8770/api/registry/register\` + \`POST /api/frame\` (or browser \`registerModel()\` from \`@spatial-tracker/sdk/provider\`).

### B. Send Proven Improvements Upstream (Two Complementary Paths)
1. **Stack-level QA win -> Gym zone** (\`docs/QA_STUDIES.md §14\`): If your project runs on a built-in Tracker stack and a QA Study run proves a win on gold footage, push it straight into the Gym study for that stack:
   \`\`\`bash
   node ../spatial-tracker/scripts/study-experiment.mjs --study ${cfg.id}/main/<study> --propose-upstream <runId>
   \`\`\`
2. **New models, new reusable stacks, configs, SDK features, or bugs -> Proposal Inbox** (\`tracker-proposals/\` + \`POST :8770/api/proposals\` -> \`~/.spatial-tracker/proposals/\`):

\`\`\`bash
# 1. Propose winning model configuration / serving parameters / calibration
npm run tracker:propose -- --kind config-tuning --title "Low-latency One-Euro tuning for fast arm motion" --summary "..."

# 2. Propose a reusable multi-modality stack preset for all projects
npm run tracker:propose -- --kind new-stack --stack-id hands-mocap-fast --categories ${cfg.categories.join(",")} --title "Fast Hands + 3D MOCAP stack"

# 3. Propose a brand-new model to integrate into spatial-tracker
npm run tracker:propose -- --kind new-model --model-id backend:my-model --category pose --runtime onnx --pool worker-onnx --title "Add MyModel 3D pose" --weights-url "https://..."

# 4. Propose a missing SDK primitive or report a Tracker bug
npm run tracker:propose -- --kind sdk-feature --title "..." --summary "..."
npm run tracker:propose -- --kind bug --title "..." --summary "..."
\`\`\`

A Spatial Tracker maintainer/agent triages all consumer proposals with \`make proposals\` inside \`../spatial-tracker\`, verifies domain-agnosticism + \`make manifest-sync && make check\`, merges to \`spatial-tracker\` \`main\`, and marks the proposal \`shipped\`.

---

## 6. SDK Link Switching

\`\`\`bash
npm run sdk:local    # Link local sibling ../spatial-tracker for simultaneous development
npm run sdk:github   # Pin github:wpulier/spatial-tracker#main for standalone CI / Vercel deploys
\`\`\`
`;
}

function buildViteReactFiles(cfg) {
  const files = new Map();
  const studyId = `${cfg.categories.slice(0, 2).join("-")}-baseline`;
  const hasHands = cfg.categories.includes("hands");
  const hasPose = cfg.categories.includes("pose");
  const hasObjects = cfg.categories.includes("objects");
  const hasRecipe = Boolean(cfg.recipe && ((cfg.recipe.zones?.length ?? 0) > 0 || (cfg.recipe.routerGates?.length ?? 0) > 0));
  const usesGpu = Array.isArray(cfg.optionalSubpaths) && cfg.optionalSubpaths.includes("/gpu");
  const usesAvatar = Array.isArray(cfg.optionalSubpaths) && cfg.optionalSubpaths.includes("/avatar");
  const safeHtmlName = escapeHtmlText(cfg.name);
  const initials = (cfg.name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2) || "ST").toUpperCase();

  files.set(
    ".gitignore",
    `node_modules/
dist/
.local-data/
.env.local
.DS_Store
`,
  );

  files.set(
    "package.json",
    `${JSON.stringify(
      {
        name: cfg.id,
        version: "0.1.0",
        private: true,
        type: "module",
        description: cfg.description,
        scripts: {
          dev: "vite",
          build: "tsc --noEmit && vite build",
          preview: `vite preview --port ${cfg.port}`,
          test: "vitest run",
          "qa:studies": "node ../spatial-tracker/scripts/qa-studies.mjs --file qa/main.studies.json",
          "tracker:propose": "node scripts/propose.mjs",
          "sdk:local": "node scripts/switch-sdk.mjs local",
          "sdk:github": "node scripts/switch-sdk.mjs github",
        },
        dependencies: {
          "@mediapipe/tasks-vision": "0.10.17",
          "@spatial-tracker/sdk": cfg.sdkSpec,
          "lucide-react": "^0.511.0",
          react: "^19.3.1",
          "react-dom": "^19.3.1",
          ...(usesAvatar
            ? {
                "@pixiv/three-vrm": "^3.4.0",
                three: "^0.175.0",
              }
            : {}),
        },
        devDependencies: {
          "@tailwindcss/postcss": "^4.1.0",
          "@types/node": "^22.15.0",
          "@types/react": "^19.1.0",
          "@types/react-dom": "^19.1.0",
          ...(usesAvatar ? { "@types/three": "^0.175.0" } : {}),
          tailwindcss: "^4.1.0",
          typescript: "^5.8.3",
          vite: "^7.3.8",
          vitest: "^3.1.3",
        },
      },
      null,
      2,
    )}\n`,
  );

  files.set(
    "tsconfig.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          lib: ["DOM", "DOM.Iterable", "ES2022"],
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "react-jsx",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          resolveJsonModule: true,
          isolatedModules: true,
          types: ["node"],
        },
        include: ["src", "vite.config.ts"],
      },
      null,
      2,
    )}\n`,
  );

  files.set(
    "vite.config.ts",
    `import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcssPostcss from "@tailwindcss/postcss";
import { spatialTrackerVitePlugin } from "@spatial-tracker/sdk/vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    ...spatialTrackerVitePlugin({
      rootDir: __dirname,
      autoMirrorDefaults: {
        projectId: ${JSON.stringify(cfg.id)},
        defaultsPath: "src/tracker-project.defaults.json",
      },
    }),
  ],
  esbuild: {
    jsx: "automatic",
  },
  css: {
    postcss: {
      plugins: [tailwindcssPostcss()],
    },
  },
  server: {
    host: "127.0.0.1",
    port: ${cfg.port},
    strictPort: false,
  },
});
`,
  );

  files.set(
    "index.html",
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeHtmlName} — Spatial Tracker Starter</title>
  </head>
  <body class="bg-[#07090F] text-white antialiased">
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  );

  files.set(
    "src/index.css",
    `@import "tailwindcss";
@source "../node_modules/@spatial-tracker/sdk/src";

:root {
  color-scheme: dark;
}

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif;
  background: #07090f;
  color: #f8fafc;
}
`,
  );

  files.set(
    "src/tracker-project.defaults.json",
    `${JSON.stringify(buildDefaultsJson(cfg), null, 2)}\n`,
  );

  files.set(
    "src/project-manifest.ts",
    `import {
  manifestFromDefaults,
  type ProjectDefaultsFile,
  type SpatialProjectManifest,
} from "@spatial-tracker/sdk/provider";
import PROJECT_DEFAULTS from "./tracker-project.defaults.json";

/**
 * Declarative Spatial Tracker manifest for ${cfg.name}.
 *
 * Every tunable model override, serving parameter, calibration setting, and gesture
 * binding lives in \`src/tracker-project.defaults.json\` so both the runtime and QA
 * promotion (\`--promote-run\`) share a single source of truth.
 */
export const PROJECT_MANIFEST: SpatialProjectManifest = manifestFromDefaults(
  PROJECT_DEFAULTS as unknown as ProjectDefaultsFile,
  {
    name: ${JSON.stringify(cfg.name)},
    description: ${JSON.stringify(cfg.description)},
    launchPath: "/",
    repoPath: ${JSON.stringify(cfg.targetDir)},
    defaultsPath: "src/tracker-project.defaults.json",
    qaDir: "qa",
    surfaces: ["main"],
  },
);
`,
  );

  files.set(
    "src/lib/runtime-mode.ts",
    `export type TrackerRuntimeMode = "local" | "standalone";

/**
 * Resolves whether this app connects to the local Mac Perception Hub (\`:8770\`)
 * or runs 100% standalone on-device (\`serviceUrl: null\`, zero localhost traffic).
 *
 * Overrides:
 * - \`?tracker=standalone\` forces pure browser on-device mode (even on localhost)
 * - \`?tracker=local\` forces local Hub mode (\`http://127.0.0.1:8770\`)
 * - Deployed non-loopback hosts default cleanly to standalone on-device mode
 */
export function resolveTrackerRuntimeMode(): {
  mode: TrackerRuntimeMode;
  serviceUrl: string | null;
} {
  const defaultMode = ${JSON.stringify(cfg.runtimeMode || "hybrid")} as "hybrid" | "standalone" | "local";
  if (typeof window === "undefined") {
    return defaultMode === "standalone"
      ? { mode: "standalone", serviceUrl: null }
      : { mode: "local", serviceUrl: "http://127.0.0.1:8770" };
  }
  const params = new URLSearchParams(window.location.search);
  const explicit = (params.get("tracker") || "").trim().toLowerCase();
  if (explicit === "standalone" || explicit === "web" || explicit === "0") {
    return { mode: "standalone", serviceUrl: null };
  }
  if (explicit === "local" || explicit === "hub" || explicit === "1") {
    return { mode: "local", serviceUrl: "http://127.0.0.1:8770" };
  }
  if (defaultMode === "standalone") {
    return { mode: "standalone", serviceUrl: null };
  }
  if (defaultMode === "local") {
    return { mode: "local", serviceUrl: "http://127.0.0.1:8770" };
  }
  const host = window.location.hostname;
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  return isLoopback
    ? { mode: "local", serviceUrl: "http://127.0.0.1:8770" }
    : { mode: "standalone", serviceUrl: null };
}
`,
  );

  files.set(
    "src/main.tsx",
    `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SpatialTrackerProvider } from "@spatial-tracker/sdk/provider";
import "./index.css";
import { App } from "./App";
import { resolveTrackerRuntimeMode } from "./lib/runtime-mode";
import { PROJECT_MANIFEST } from "./project-manifest";

const runtime = resolveTrackerRuntimeMode();
const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <SpatialTrackerProvider
        project={PROJECT_MANIFEST}
        serviceUrl={runtime.serviceUrl}
        useHubSignaling={runtime.mode === "local"}
      >
        <App />
      </SpatialTrackerProvider>
    </StrictMode>,
  );
}
`,
  );

  files.set(
    "src/lib/frame-telemetry.ts",
    `import type { SpatialFrame, SpatialHand, SpatialPose } from "@spatial-tracker/sdk/provider";

export interface HandTelemetryRow {
  id: string;
  handedness: SpatialHand["handedness"];
  score: number;
  palmX: number;
  palmY: number;
  pinchDistance: number;
  openness: number;
  wristRollDeg: number | null;
  hasWorld3D: boolean;
}

export interface PoseTelemetrySnapshot {
  rigFormat: SpatialPose["rigFormat"];
  jointCount: number;
  hasWorld3D: boolean;
  bodyHeightM: number | null;
  rootMeters: { x: number; y: number; z: number } | null;
  jointAnglesDeg: Record<string, number>;
  footContact: { left: boolean; right: boolean } | null;
}

export interface LiveFrameTelemetry {
  frameSeq: number;
  timestampMs: number;
  hands: HandTelemetryRow[];
  pose: PoseTelemetrySnapshot | null;
  poseCount: number;
  objectsCount: number;
  objectLabels: string[];
  hasDepth: boolean;
  hasFace: boolean;
  zones: Array<{ id: string; label: string; inside: boolean; dwellMs: number; crossCount: number }>;
  recipeSignals: Record<string, number>;
}

export const EMPTY_LIVE_TELEMETRY: LiveFrameTelemetry = {
  frameSeq: 0,
  timestampMs: 0,
  hands: [],
  pose: null,
  poseCount: 0,
  objectsCount: 0,
  objectLabels: [],
  hasDepth: false,
  hasFace: false,
  zones: [],
  recipeSignals: {},
};

/**
 * Pure frame extractor transforming a raw 60 fps \`SpatialFrame\` into compact telemetry
 * ready for UI inspection or domain-specific kinematic logic.
 */
export function extractFrameTelemetry(frame: SpatialFrame): LiveFrameTelemetry {
  const hands: HandTelemetryRow[] = (frame.hands ?? []).map((h) => ({
    id: h.id,
    handedness: h.handedness,
    score: h.score,
    palmX: h.palmCenter.x,
    palmY: h.palmCenter.y,
    pinchDistance: h.pinchDistance,
    openness: h.openness,
    wristRollDeg: typeof h.wristRollDeg === "number" ? h.wristRollDeg : null,
    hasWorld3D: Array.isArray(h.worldLandmarks) && h.worldLandmarks.length >= 21,
  }));

  const p = frame.pose ?? frame.poses?.[0] ?? null;
  const pose: PoseTelemetrySnapshot | null = p
    ? {
        rigFormat: p.rigFormat,
        jointCount: p.landmarks?.length ?? 0,
        hasWorld3D: Array.isArray(p.worldLandmarks) && p.worldLandmarks.length > 0,
        bodyHeightM: typeof p.bodyHeightM === "number" ? p.bodyHeightM : null,
        rootMeters: p.rootMeters ? { ...p.rootMeters } : null,
        jointAnglesDeg: p.jointAnglesDeg ? { ...p.jointAnglesDeg } : {},
        footContact: p.footContact ? { ...p.footContact } : null,
      }
    : null;

  return {
    frameSeq: frame.frameSeq,
    timestampMs: frame.timestampMs,
    hands,
    pose,
    poseCount: frame.poses?.length ?? (p ? 1 : 0),
    objectsCount: frame.objects?.length ?? 0,
    objectLabels: (frame.objects ?? []).slice(0, 6).map((o) => o.label),
    hasDepth: Boolean(frame.depth),
    hasFace: Boolean(frame.face),
    zones: Object.values(frame.zones ?? {}).map((z) => ({
      id: z.id,
      label: z.label || z.id,
      inside: z.inside,
      dwellMs: z.dwellMs,
      crossCount: z.crossCount,
    })),
    recipeSignals: frame.recipeSignals ? { ...frame.recipeSignals } : {},
  };
}
`,
  );

  files.set(
    "src/lib/frame-telemetry.test.ts",
    `import { describe, expect, it } from "vitest";
import { createEmptySpatialFrame } from "@spatial-tracker/sdk/provider";
import { PROJECT_MANIFEST } from "../project-manifest";
import { extractFrameTelemetry } from "./frame-telemetry";

describe(${JSON.stringify(`${cfg.name} starter telemetry & manifest`)}, () => {
  it(${JSON.stringify(`exports a valid SpatialProjectManifest bound to ${cfg.id}`)}, () => {
    expect(PROJECT_MANIFEST.id).toBe(${JSON.stringify(cfg.id)});
    expect(PROJECT_MANIFEST.categories).toEqual(${JSON.stringify(cfg.categories)});
    expect(PROJECT_MANIFEST.defaultsPath).toBe("src/tracker-project.defaults.json");
  });

  it("extracts hand and 3D pose MOCAP fields cleanly from a SpatialFrame", () => {
    const frame = createEmptySpatialFrame("webcam");
    frame.frameSeq = 42;
    frame.hands = [
      {
        id: "hand-r",
        handedness: "Right",
        score: 0.96,
        landmarks: Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 })),
        worldLandmarks: Array.from({ length: 21 }, () => ({ x: 0.01, y: 0.02, z: -0.03 })),
        pinchDistance: 0.08,
        openness: 0.84,
        palmCenter: { x: 0.52, y: 0.44 },
        indexTip: { x: 0.55, y: 0.36 },
        scaleNorm: 0.22,
        wristRollDeg: 12.5,
      },
    ];
    frame.pose = {
      rigFormat: "apple-vision-17",
      score: 0.94,
      landmarks: Array.from({ length: 17 }, () => ({ x: 0.5, y: 0.5, z: 0 })),
      worldLandmarks: Array.from({ length: 17 }, () => ({ x: 0, y: 1.1, z: 1.8 })),
      bodyHeightM: 1.78,
      rootMeters: { x: 0.04, y: 0.92, z: 1.85 },
      jointAnglesDeg: { rightElbow: 142, rightShoulder: 68, spineTilt: 4 },
      footContact: { left: true, right: true },
    };

    const snap = extractFrameTelemetry(frame);
    expect(snap.frameSeq).toBe(42);
    expect(snap.hands).toHaveLength(1);
    expect(snap.hands[0].handedness).toBe("Right");
    expect(snap.hands[0].hasWorld3D).toBe(true);
    expect(snap.pose?.rigFormat).toBe("apple-vision-17");
    expect(snap.pose?.bodyHeightM).toBe(1.78);
    expect(snap.pose?.jointAnglesDeg.rightElbow).toBe(142);
  });
});
`,
  );

  files.set(
    "src/App.tsx",
    `import { useEffect, useRef, useState } from "react";
import { Circle, FlipHorizontal2, Play, Square } from "lucide-react";
import {
  useSimDatasetReplay,
  useSpatialTracker,
  useSpatialTrackerActions,
  useStackHealth,
} from "@spatial-tracker/sdk/provider";
import { ${usesAvatar ? "" : "SpatialOverlayCanvas, "}TrackerServiceBadge } from "@spatial-tracker/sdk/overlay";
import { useSessionRecorder, type SpatialOverlayCaptureRefs } from "@spatial-tracker/sdk/capture";${usesAvatar ? `\nimport { AvatarMirror3DStage } from "@spatial-tracker/sdk/avatar";` : ""}${usesGpu ? `\nimport type { TextureBankSlot } from "@spatial-tracker/sdk/gpu";` : ""}
import PROJECT_DEFAULTS from "./tracker-project.defaults.json";
import { PROJECT_MANIFEST } from "./project-manifest";
import {
  EMPTY_LIVE_TELEMETRY,
  extractFrameTelemetry,
  type LiveFrameTelemetry,
} from "./lib/frame-telemetry";

const STARTER_STUDY_ID = ${JSON.stringify(studyId)};

export function App() {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();
  const lanes = useStackHealth();
  const simReplay = useSimDatasetReplay();
  const captureRefs = useRef<SpatialOverlayCaptureRefs | null>(null);
  const [telemetry, setTelemetry] = useState<LiveFrameTelemetry>(EMPTY_LIVE_TELEMETRY);

  const recorder = useSessionRecorder({
    channel: tracker.channel,
    serviceUrl: tracker.serviceUrl,
    previewSource: tracker.previewSource,
    mirrorX: tracker.config.calibration.mirrorX,
    overlayCaptureRefs: captureRefs,
    buildMeta: () => ({
      origin: "app-capture",
      schemaId: \`\${PROJECT_MANIFEST.id}-telemetry-v1\`,
      projectId: PROJECT_MANIFEST.id,
      surface: "main",
      study: STARTER_STUDY_ID,
      recipe: PROJECT_DEFAULTS,
    }),
  });${usesGpu ? `\n  const gpuSlots: TextureBankSlot[] = [${[cfg.categories.includes("depth") ? `"depth"` : null, cfg.categories.includes("segmentation") ? `"segAlpha"` : null, cfg.categories.includes("motion") ? `"flow"` : null].filter(Boolean).join(", ")}];` : ""}

  // Throttled 12 Hz UI telemetry mirror; real app loops should subscribe directly to tracker.channel (60 fps, 0 re-renders).
  useEffect(() => {
    let lastEmit = 0;
    return tracker.channel.subscribe((frame) => {
      const now = performance.now();
      if (now - lastEmit < 80) return;
      lastEmit = now;
      setTelemetry(extractFrameTelemetry(frame));
    });
  }, [tracker.channel]);

  const handleToggleStart = () => {
    if (tracker.running) {
      actions.stop();
    } else {
      void actions.smartStart();
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#07090F] text-slate-100">
      {/* Minimal Starter Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0B0F1A]/90 px-5 py-3 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-400/15 text-[13px] font-bold text-emerald-300 ring-1 ring-emerald-400/30">
            {${JSON.stringify(initials)}}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[14px] font-semibold tracking-tight text-white">
                {${JSON.stringify(cfg.name)}}
              </h1>
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-white/60">
                Tracker Starter
              </span>
              {simReplay.active && (
                <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-200">
                  Sim: {simReplay.params?.clipId}
                </span>
              )}
            </div>
            <p className="text-[11.5px] text-white/45">{${JSON.stringify(cfg.description)}}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleStart}
            className={\`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold transition \${
              tracker.running
                ? "bg-rose-500/90 text-white hover:bg-rose-500"
                : "bg-emerald-400 text-[#05080D] hover:bg-emerald-300"
            }\`}
          >
            {tracker.running ? <Square size={11} /> : <Play size={11} />}
            {tracker.running ? "Stop Feed" : "Start Camera"}
          </button>

          <button
            type="button"
            title="Mirror video horizontally"
            onClick={() =>
              actions.updateCalibration({ mirrorX: !tracker.config.calibration.mirrorX })
            }
            className={\`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition \${
              tracker.config.calibration.mirrorX
                ? "border-white/20 bg-white/10 text-white"
                : "border-white/10 bg-white/[0.03] text-white/60 hover:text-white"
            }\`}
          >
            <FlipHorizontal2 size={12} />
            Mirror
          </button>

          <button
            type="button"
            disabled={!tracker.running || recorder.saving || tracker.isStandalone}
            title={
              tracker.isStandalone
                ? "Connect local Hub (:8770) to record QA clips"
                : "Record a QA study clip to the local Vault"
            }
            onClick={() => void (recorder.recording ? recorder.stop() : recorder.start())}
            className={\`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 \${
              recorder.recording
                ? "border-rose-400/50 bg-rose-500/20 text-rose-200"
                : "border-white/12 bg-white/[0.04] text-white/80 hover:bg-white/10"
            }\`}
          >
            <Circle
              size={10}
              className={recorder.recording ? "animate-pulse fill-rose-400 text-rose-400" : "fill-rose-400/70 text-rose-400/70"}
            />
            {recorder.recording
              ? \`Rec \${(recorder.elapsedMs / 1000).toFixed(1)}s\`
              : recorder.saving
                ? "Saving…"
                : "Record Clip"}
          </button>

          <TrackerServiceBadge
            projectId={PROJECT_MANIFEST.id}
            theme="dark"
            showCameraControls
          />
        </div>
      </header>

      {/* Main Workspace: Live Camera + Perception Overlay + Raw Stream Telemetry */}
      <main className="mx-auto grid w-full max-w-[1440px] flex-1 grid-cols-1 gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Primary Live Perception Stage */}
        <section className="flex flex-col overflow-hidden rounded-3xl border border-white/[0.08] bg-[#0B0F1A]">
          <div className="relative aspect-video w-full bg-[#06070A]">${usesAvatar ? `
            <AvatarMirror3DStage
              channel={tracker.channel}
              serviceUrl={tracker.serviceUrl || undefined}
              mirrorX={tracker.config.calibration.mirrorX}
              className="h-full w-full"
            />` : `
            <SpatialOverlayCanvas
              channel={tracker.channel}
              videoStream={tracker.videoStream}
              mjpegUrl={tracker.mjpegUrl}
              onMjpegError={actions.refreshBlackmagicStream}
              previewSource={tracker.previewSource}
              layers={tracker.config.layers}
              mirrorX={tracker.config.calibration.mirrorX}
              captureRefs={captureRefs}
              className="h-full w-full"
            />`}

            {!tracker.running && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#07090F]/75 p-6 text-center backdrop-blur-sm">
                <p className="text-[15px] font-semibold text-white">
                  Camera &amp; Perception Stream Ready
                </p>
                <p className="mt-1.5 max-w-md text-[12.5px] leading-relaxed text-white/55">
                  Click <strong>Start Camera</strong> for live tracking, or open the{" "}
                  <strong>Tracker</strong> badge above to pick Webcam, Mac ANE, Blackmagic iPhone
                  SRT, Phone QR, or a Dataset Vault clip.
                </p>
                <button
                  type="button"
                  onClick={() => void actions.smartStart()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-emerald-400 px-5 py-2 text-[13px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
                >
                  <Play size={13} />
                  Start Camera
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-black/30 px-4 py-2 text-[11px] text-white/60">
            <div className="flex items-center gap-3">
              <span className="font-mono text-emerald-300">{Math.round(tracker.summary.fps)} fps</span>
              <span>Source: {tracker.sourceLabel || tracker.config.sourceKind}</span>
              <span>Seq #{telemetry.frameSeq}</span>
            </div>
            <div className="flex items-center gap-2">
              {recorder.savedDatasetId && (
                <span className="text-emerald-300">Saved clip: {recorder.savedDatasetId}</span>
              )}
              {recorder.error && <span className="text-rose-300">{recorder.error}</span>}
              {tracker.error && <span className="text-rose-300">{tracker.error}</span>}
            </div>
          </div>
        </section>

        {/* Live Perception Telemetry Inspector (proves clean SpatialFrame access for app devs) */}
        <aside className="flex flex-col gap-3">
          {/* Active Perception Lanes */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0F1A] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-wider text-white/50">
                Active Stack
              </h2>
              <span className="font-mono text-[11px] text-white/45">project:{PROJECT_MANIFEST.id}</span>
            </div>
            <div className="mt-2.5 space-y-1.5">
              {lanes.map((lane) => (
                <div
                  key={lane.categoryId}
                  className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.025] px-3 py-2 text-[12px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-white">{lane.label}</div>
                    <div className="truncate text-[11px] text-white/50">
                      {lane.actualModelName ?? lane.requestedModelName}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 font-mono text-[10.5px] text-emerald-300">
                    {lane.latencyMs != null ? \`\${Math.round(lane.latencyMs)}ms\` : lane.uiState}
                  </span>
                </div>
              ))}
            </div>
          </div>
${hasHands ? `
          {/* Hands Stream Telemetry */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0F1A] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-wider text-white/50">
                Hands <code className="font-mono text-[11px] normal-case text-white/40">frame.hands</code>
              </h2>
              <span className="font-mono text-[11px] text-emerald-300">
                {telemetry.hands.length} detected
              </span>
            </div>
            {telemetry.hands.length === 0 ? (
              <p className="mt-2 text-[12px] text-white/40">Raise a hand in view to inspect live 21-pt telemetry.</p>
            ) : (
              <div className="mt-2.5 space-y-2">
                {telemetry.hands.map((hand) => (
                  <div
                    key={hand.id}
                    className="rounded-xl border border-white/[0.06] bg-white/[0.025] p-2.5 font-mono text-[11px]"
                  >
                    <div className="flex items-center justify-between text-white">
                      <span className="font-semibold">{hand.handedness} Hand</span>
                      <span className="text-white/50">{hand.hasWorld3D ? "3D metric" : "2D/ANE"}</span>
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-white/65">
                      <span>palm: ({hand.palmX.toFixed(2)}, {hand.palmY.toFixed(2)})</span>
                      <span>open: {Math.round(hand.openness * 100)}%</span>
                      <span>pinch: {hand.pinchDistance.toFixed(3)}</span>
                      <span>roll: {hand.wristRollDeg != null ? \`\${Math.round(hand.wristRollDeg)}°\` : "—"}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
` : ""}${hasPose ? `
          {/* 3D MOCAP / Body Pose Telemetry */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0F1A] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-wider text-white/50">
                MOCAP <code className="font-mono text-[11px] normal-case text-white/40">frame.pose</code>
              </h2>
              <span className="font-mono text-[11px] text-sky-300">
                {telemetry.pose ? telemetry.pose.rigFormat : "waiting"}
              </span>
            </div>
            {!telemetry.pose ? (
              <p className="mt-2 text-[12px] text-white/40">Step into frame to inspect 3D joints, angles, and root coordinates.</p>
            ) : (
              <div className="mt-2.5 space-y-2 font-mono text-[11px] text-white/75">
                <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.025] p-2.5">
                  <span>joints: {telemetry.pose.jointCount}</span>
                  <span>3D: {telemetry.pose.hasWorld3D ? "yes" : "2D"}</span>
                  <span>height: {telemetry.pose.bodyHeightM != null ? \`\${telemetry.pose.bodyHeightM.toFixed(2)}m\` : "—"}</span>
                  <span>people: {telemetry.poseCount}</span>
                </div>
                {telemetry.pose.rootMeters && (
                  <div className="rounded-xl border border-white/[0.06] bg-white/[0.025] px-2.5 py-1.5">
                    root (m): ({telemetry.pose.rootMeters.x.toFixed(2)}, {telemetry.pose.rootMeters.y.toFixed(2)}, {telemetry.pose.rootMeters.z.toFixed(2)})
                  </div>
                )}
                {Object.keys(telemetry.pose.jointAnglesDeg).length > 0 && (
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 rounded-xl border border-white/[0.06] bg-white/[0.025] p-2.5 text-[10.5px]">
                    {Object.entries(telemetry.pose.jointAnglesDeg)
                      .slice(0, 6)
                      .map(([k, v]) => (
                        <span key={k} className="truncate">
                          {k}: {Math.round(v)}°
                        </span>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
` : ""}${hasRecipe || hasObjects ? `
          {/* Declarative Spatial Zones & Signals */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0F1A] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[12px] font-semibold uppercase tracking-wider text-white/50">
                Recipe &amp; Zones
              </h2>
              <span className="font-mono text-[11px] text-emerald-300">
                {telemetry.zones.length} zones · {telemetry.objectsCount} obj
              </span>
            </div>
            <div className="mt-2 space-y-1.5 font-mono text-[11px]">
              {telemetry.zones.map((z) => (
                <div
                  key={z.id}
                  className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.025] px-2.5 py-1.5"
                >
                  <span className="truncate text-white/80">{z.label}</span>
                  <span className={z.inside ? "text-emerald-300" : "text-white/45"}>
                    {z.inside ? \`IN \${(z.dwellMs / 1000).toFixed(1)}s\` : \`×\${z.crossCount}\`}
                  </span>
                </div>
              ))}
              {Object.entries(telemetry.recipeSignals).map(([k, v]) => (
                <div key={k} className="flex items-center justify-between text-[10.5px] text-sky-200/85">
                  <span className="truncate">{k}</span>
                  <span>{v.toFixed(2)}</span>
                </div>
              ))}
              {telemetry.objectLabels.length > 0 && (
                <div className="text-[10.5px] text-amber-200/80">
                  objects: {telemetry.objectLabels.join(", ")}
                </div>
              )}
            </div>
          </div>
` : ""}${usesGpu ? `
          {/* Opt-in @spatial-tracker/sdk/gpu Texture Bank */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#0B0F1A] p-4 text-[11.5px]">
            <div className="font-semibold uppercase tracking-wider text-white/50">
              GPU Fields <code className="font-mono text-[10.5px] normal-case text-emerald-300">/gpu</code>
            </div>
            <p className="mt-1 text-white/55">
              Wired for zero-copy WebGL2 texture upload ({gpuSlots.join(", ") || "depth"}) via{" "}
              <code className="text-sky-200">SpatialGpuPipeline</code> &amp;{" "}
              <code className="text-sky-200">tracker.channel.getFieldBank()</code>.
            </p>
          </div>
` : ""}
          {/* Next Steps Card for App Developer */}
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4 text-[11.5px] leading-relaxed text-white/55">
            <div className="font-semibold text-white/80">Ready for App Development</div>
            <p className="mt-1">
              Read <code className="text-emerald-300">AGENTS.md</code> for the complete Spatial
              Tracker contract, 60 fps stream subscription, QA Studies, and{" "}
              <code className="text-emerald-300">npm run tracker:propose</code> to contribute
              model discoveries back to Spatial Tracker without coupling repos.
            </p>
          </div>
        </aside>
      </main>
    </div>
  );
}
`,
  );

  files.set(
    "scripts/propose.mjs",
    `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const candidates = [
  path.resolve(repoRoot, "node_modules/@spatial-tracker/sdk/scripts/propose-to-tracker.mjs"),
  path.resolve(repoRoot, "../spatial-tracker/scripts/propose-to-tracker.mjs"),
  path.resolve(repoRoot, "../spatial-tracker-platform/scripts/propose-to-tracker.mjs"),
];
const scriptPath = candidates.find((p) => fs.existsSync(p));
if (!scriptPath) {
  console.error("Could not find propose-to-tracker.mjs in @spatial-tracker/sdk or sibling ../spatial-tracker.");
  process.exit(1);
}

const res = spawnSync(process.execPath, [scriptPath, "--cwd", repoRoot, ...process.argv.slice(2)], {
  stdio: "inherit",
});
process.exit(res.status ?? 1);
`,
  );

  files.set(
    "scripts/switch-sdk.mjs",
    `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const mode = process.argv[2] || "local";
const pkgPath = path.join(repoRoot, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

const nextSpec =
  mode === "github"
    ? "github:wpulier/spatial-tracker#main"
    : mode === "local"
      ? "file:../spatial-tracker"
      : mode;

pkg.dependencies = pkg.dependencies || {};
pkg.dependencies["@spatial-tracker/sdk"] = nextSpec;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\\n", "utf8");
console.log(\`Updated @spatial-tracker/sdk -> \${nextSpec}. Run 'npm install' to apply.\`);
`,
  );

  return files;
}

function buildNextJsFiles(cfg) {
  const files = new Map();
  files.set(
    "src/lib/tracker-project.defaults.json",
    `${JSON.stringify(buildDefaultsJson(cfg), null, 2)}\n`,
  );
  files.set(
    "src/lib/tracker-project.ts",
    `import { manifestFromDefaults, type ProjectDefaultsFile } from "@spatial-tracker/sdk/provider";
import DEFAULTS from "./tracker-project.defaults.json";

export const PROJECT_MANIFEST = manifestFromDefaults(DEFAULTS as unknown as ProjectDefaultsFile, {
  name: ${JSON.stringify(cfg.name)},
  description: ${JSON.stringify(cfg.description)},
  launchPath: "/",
  repoPath: ${JSON.stringify(cfg.targetDir)},
  defaultsPath: "src/lib/tracker-project.defaults.json",
  qaDir: "qa",
  surfaces: ["main"],
});
`,
  );
  files.set(
    "README.md",
    `# ${cfg.name} (Next.js Spatial Tracker Scaffold)\n\nWrap your App Router root layout with:\n\n\`\`\`tsx\nimport { SpatialTrackerProvider } from "@spatial-tracker/sdk/provider";\nimport { PROJECT_MANIFEST } from "@/lib/tracker-project";\n\n<SpatialTrackerProvider project={PROJECT_MANIFEST} useHubSignaling>\n  {children}\n</SpatialTrackerProvider>\n\`\`\`\n\nAdd \`@source "../node_modules/@spatial-tracker/sdk/src";\` in \`globals.css\`.\n`,
  );
  return files;
}

function buildHeadlessPythonFiles(cfg) {
  const files = new Map();
  files.set(
    "tracker_defaults.json",
    `${JSON.stringify(buildDefaultsJson(cfg), null, 2)}\n`,
  );
  files.set(
    "main.py",
    `#!/usr/bin/env python3
"""Headless Spatial Tracker consumer (${cfg.name}) connecting directly to :8770 HTTP & :8771 WS."""
from __future__ import annotations

import json
import urllib.request
from pathlib import Path

HUB_URL = "http://127.0.0.1:8770"
DEFAULTS = json.loads((Path(__file__).parent / "tracker_defaults.json").read_text(encoding="utf-8"))


def register_project() -> dict:
    payload = {
        "id": DEFAULTS["projectId"],
        "name": ${JSON.stringify(cfg.name)},
        "description": ${JSON.stringify(cfg.description)},
        "categories": DEFAULTS["categories"],
        "recommendedModels": DEFAULTS.get("modelOverrides", {}),
        "actions": DEFAULTS.get("actions", []),
        "repoPath": str(Path(__file__).parent.resolve()),
        "defaultsPath": "tracker_defaults.json",
        "qaDir": "qa",
        "surfaces": ["main"],
    }
    req = urllib.request.Request(
        f"{HUB_URL}/api/projects/register",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=3) as res:
        return json.loads(res.read().decode("utf-8"))


if __name__ == "__main__":
    print(json.dumps(register_project(), indent=2))
`,
  );
  return files;
}

export async function scaffoldProject(opts) {
  const slug = String(opts.slug || "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new Error(`Invalid project slug '${slug}'. Use lowercase kebab-case (2-49 chars).`);
  }

  const template = String(opts.template || "vite-react").trim().toLowerCase();
  if (!VALID_TEMPLATES.includes(template)) {
    throw new Error(`Invalid template '${template}'. Expected one of: ${VALID_TEMPLATES.join(", ")}`);
  }

  const workspaceParent = path.resolve(TRACKER_REPO_ROOT, "..");
  const targetDir = path.resolve(opts.dir || path.join(workspaceParent, slug));
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0 && !opts.force) {
    throw new Error(`Target directory already exists and is not empty: ${targetDir} (pass --force to overwrite)`);
  }

  const blueprintId = opts.blueprint ? String(opts.blueprint).trim().toLowerCase() : null;
  const blueprint = blueprintId ? PROJECT_BLUEPRINTS[blueprintId] ?? null : null;
  if (blueprintId && !blueprint) {
    throw new Error(
      `Unknown blueprint '${blueprintId}'. Expected one of: ${Object.keys(PROJECT_BLUEPRINTS).join(", ")}`,
    );
  }

  const name = String(opts.name || titleFromSlug(slug)).trim();
  const explicitCategories =
    typeof opts.categories === "string"
      ? opts.categories.split(",").map((s) => s.trim()).filter(Boolean)
      : Array.isArray(opts.categories)
        ? opts.categories
        : null;
  const categories = explicitCategories ?? (blueprint ? [...blueprint.categories] : ["hands"]);
  const finalCategories = categories.length > 0 ? Array.from(new Set(categories)) : ["hands"];
  const explicitModels =
    typeof opts.models === "object" && opts.models !== null ? { ...opts.models } : parseModelsFlag(opts.models);
  const parsedModels = {
    ...(blueprint?.models ?? {}),
    ...explicitModels,
  };
  // Default hands to zero-lag on-device 3D MediaPipe Hands unless explicitly pinned
  if (finalCategories.includes("hands") && !parsedModels.hands) {
    parsedModels.hands = "browser:mediapipe-hands";
  }
  const models = parsedModels;
  const productionModels = {
    ...(blueprint?.productionModels ?? {}),
    ...parseProductionModelsFlag(opts.productionModels),
  };
  const explicitActions =
    typeof opts.actions === "string"
      ? opts.actions.split(",").map((s) => s.trim()).filter(Boolean)
      : Array.isArray(opts.actions)
        ? opts.actions
        : null;
  const actions = explicitActions ?? (blueprint ? [...blueprint.actions] : []);
  const recipe = parseRecipeJsonOption(opts.recipeJson) ?? blueprint?.recipe ?? null;
  const coordinateGraph = blueprint?.coordinateGraph ?? null;
  const optionalSubpaths = blueprint?.optionalSubpaths ?? [];
  const runtimeMode = ["hybrid", "standalone", "local"].includes(String(opts.runtimeMode || "").toLowerCase())
    ? String(opts.runtimeMode).toLowerCase()
    : "hybrid";
  const port = pickNextFreePort(workspaceParent, opts.port);
  const description = String(
    opts.description || `${finalCategories.join(" + ")} spatial perception workspace powered by Spatial Tracker`,
  ).trim();
  const sdkSpec = resolveSdkSpec(opts.sdk, targetDir);
  const defaultsPath =
    template === "headless-python"
      ? "tracker_defaults.json"
      : template === "nextjs-app"
        ? "src/lib/tracker-project.defaults.json"
        : "src/tracker-project.defaults.json";

  const cfg = {
    id: slug,
    name,
    description,
    template,
    blueprintId,
    runtimeMode,
    optionalSubpaths,
    targetDir,
    port,
    categories: finalCategories,
    models,
    productionModels,
    recipe,
    coordinateGraph,
    actions,
    sdkSpec,
    defaultsPath,
  };

  const files =
    template === "vite-react"
      ? buildViteReactFiles(cfg)
      : template === "nextjs-app"
        ? buildNextJsFiles(cfg)
        : buildHeadlessPythonFiles(cfg);

  // Shared metadata, QA Studies stubs, upstream proposal folder, and developer handoff docs
  files.set(
    "spatial-project.json",
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: cfg.id,
        name: cfg.name,
        description: cfg.description,
        template: cfg.template,
        port: cfg.port,
        url: `http://127.0.0.1:${cfg.port}/`,
        defaultsPath: cfg.defaultsPath,
        qaDir: "qa",
        surfaces: ["main"],
        categories: cfg.categories,
        sdkSpec: cfg.sdkSpec,
        trackerHubUrl: "http://127.0.0.1:8770",
        createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
      null,
      2,
    )}\n`,
  );

  files.set("qa/main.studies.json", `${JSON.stringify(buildStudiesJson(cfg), null, 2)}\n`);
  files.set("qa/main.goal.json", `${JSON.stringify(buildGoalJson(cfg), null, 2)}\n`);
  files.set(
    "tracker-proposals/README.md",
    `# Upstream Proposals to Spatial Tracker\n\nThis folder stores versioned JSON proposals submitted from \`${cfg.id}\` back to \`spatial-tracker\` (better model configs, reusable stacks, new models not yet in Tracker, SDK hooks, or bugs).\n\nSubmit a new proposal:\n\n\`\`\`bash\nnpm run tracker:propose -- --kind <config-tuning|new-stack|new-model|sdk-feature|bug> --title "..." --summary "..."\n\`\`\`\n\nProposals are saved here **and** delivered to Spatial Tracker's shared inbox (\`~/.spatial-tracker/proposals/\` via \`POST http://127.0.0.1:8770/api/proposals\`), keeping this repository strictly decoupled from \`spatial-tracker\`.\n`,
  );
  files.set("AGENTS.md", buildAgentsMd(cfg));
  files.set(
    "CLAUDE.md",
    `# CLAUDE.md\n\nRead [AGENTS.md](./AGENTS.md) first for the complete ${cfg.name} + Spatial Tracker architecture, camera feeds, QA Studies, and upstream proposal workflow.\n`,
  );
  if (!files.has("README.md")) {
    files.set(
      "README.md",
      `# ${cfg.name}\n\n${cfg.description}\n\n- Standalone project on \`http://127.0.0.1:${cfg.port}\`\n- Powered by \`@spatial-tracker/sdk\` + Local Perception Hub (\`:8770\`)\n- Active starting stack: ${cfg.categories.map((c) => `\`${c}\``).join(", ")}\n\n## Run\n\n\`\`\`bash\nnpm install\nnpm run dev\n\`\`\`\n\nSee [AGENTS.md](./AGENTS.md) for the full developer & AI agent guide.\n`,
    );
  }

  for (const [relPath, content] of files.entries()) {
    writeFileSafe(path.join(targetDir, relPath), content);
  }

  // Convenience symlink into the Hub's Dataset Vault for QA Studies (git-ignored)
  if (!opts.noSymlink) {
    try {
      const vaultProjectDir = path.join(os.homedir(), ".spatial-tracker", "datasets", "projects", cfg.id);
      fs.mkdirSync(vaultProjectDir, { recursive: true });
      const linkParent = path.join(targetDir, ".local-data");
      fs.mkdirSync(linkParent, { recursive: true });
      const linkPath = path.join(linkParent, "tracker-footage");
      if (!fs.existsSync(linkPath)) {
        fs.symlinkSync(vaultProjectDir, linkPath);
      }
    } catch {
      // ignore symlink failure on restricted filesystems
    }
  }

  // Initialize standalone git repo unless skipped
  if (!opts.noGit && !fs.existsSync(path.join(targetDir, ".git"))) {
    try {
      execSync("git init -b main", { cwd: targetDir, stdio: "ignore" });
    } catch {
      execSync("git init", { cwd: targetDir, stdio: "ignore" });
    }
  }

  // Optional pre-registration into :8770 Hub so the project appears in Studio Powering immediately
  let hubRegistered = false;
  if (opts.register) {
    const hubUrl = String(opts.hubUrl || "http://127.0.0.1:8770").replace(/\/+$/, "");
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 2500);
      try {
        const res = await fetch(`${hubUrl}/api/projects/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: cfg.id,
            name: cfg.name,
            description: cfg.description,
            url: `http://127.0.0.1:${cfg.port}/`,
            categories: cfg.categories,
            recommendedModels: cfg.models,
            ...(cfg.productionModels && Object.keys(cfg.productionModels).length > 0
              ? { productionModels: cfg.productionModels }
              : {}),
            ...(cfg.recipe ? { defaultRecipe: cfg.recipe } : {}),
            actions: cfg.actions,
            repoPath: cfg.targetDir,
            defaultsPath: cfg.defaultsPath,
            qaDir: "qa",
            surfaces: ["main"],
          }),
          signal: ac.signal,
        });
        hubRegistered = res.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      hubRegistered = false;
    }
  }

  return {
    ok: true,
    project: cfg,
    filesWritten: Array.from(files.keys()).sort(),
    hubRegistered,
  };
}

function printHelp() {
  console.log(`Usage: node scripts/create-project.mjs <slug> [options]

Options:
  --name "<Name>"                 Human display name (default: Title Case from slug)
  --description "<Desc>"          One-line project description
  --template <tpl>                vite-react (default) | nextjs-app | headless-python
  --dir <path>                    Target repo folder (default: ../<slug>)
  --port <num>                    Local dev server port (auto-picked starting at 5175)
  --categories <c1,c2,...>        Modalities from the 20 built-ins (default: hands)
  --models <cat=id,cat2=id2>      Initial recommended model pins (omitted categories inherit Global Defaults)
  --actions <a1,a2,...>           Gesture actions (default: empty for pure telemetry)
  --sdk <local|github|spec>       SDK dependency mode (default: local)
  --register                      Pre-register with :8770 Hub immediately (shows in Studio Powering)
  --hub-url <url>                 Hub URL for --register (default: http://127.0.0.1:8770)
  --no-git                        Skip git init
  --no-symlink                    Skip .local-data/tracker-footage symlink
  --force                         Overwrite into existing non-empty directory
`);
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const slug = positional[0] || flags.slug || flags.name;
  if (flags.help || flags.h || !slug) {
    printHelp();
    process.exit(flags.help || flags.h ? 0 : 1);
  }
  const result = await scaffoldProject({
    slug,
    name: flags.name,
    description: flags.description,
    template: flags.template,
    blueprint: flags.blueprint,
    recipeJson: flags["recipe-json"],
    productionModels: flags["production-models"],
    runtimeMode: flags["runtime-mode"],
    dir: flags.dir,
    port: flags.port,
    categories: flags.categories,
    models: flags.models,
    actions: flags.actions,
    sdk: flags.sdk,
    register: Boolean(flags.register),
    hubUrl: flags["hub-url"],
    noGit: Boolean(flags["no-git"]),
    noSymlink: Boolean(flags["no-symlink"]),
    force: Boolean(flags.force),
  });
  console.log(JSON.stringify(result, null, 2));
}

const isDirectRun =
  process.argv[1] &&
  fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
