/**
 * Pure Spatial Project Blueprint Catalog (`src/core/project-blueprints.ts`).
 *
 * ZERO React, DOM, Three.js, GPU, or Node imports — shared by Studio's "Fork to Project"
 * modal and `@spatial-tracker/sdk/provider` consumers.
 */

import type { CategoryId, ExperienceActionId } from "../protocol";
import type { SpatialProjectRecipe } from "./spatial-recipe";
import {
  createDefaultCoordinateGraph,
  type SpatialCoordinateGraph,
} from "./spatial-transforms";

export type ProjectBlueprintId =
  | "hand-ui-cursor"
  | "tabletop-zones"
  | "relight-depth-ar"
  | "flow-reactive-gpu"
  | "avatar-mirror-3d"
  | "projector-multiwall"
  | "custom-recipe";

export type OptionalSdkSubpath = "/gpu" | "/avatar";

export interface SpatialProjectBlueprint {
  id: ProjectBlueprintId;
  name: string;
  tagline: string;
  description: string;
  categories: CategoryId[];
  modelOverrides: Partial<Record<CategoryId, string>>;
  productionModels: Partial<Record<CategoryId, string | null>>;
  actions: ExperienceActionId[];
  optionalSubpaths: OptionalSdkSubpath[];
  recipe?: SpatialProjectRecipe;
  coordinateGraph?: SpatialCoordinateGraph;
  studyQuestion: string;
}

export const PROJECT_BLUEPRINTS: readonly SpatialProjectBlueprint[] = [
  {
    id: "hand-ui-cursor",
    name: "Hand UI Cursor",
    tagline: "Zero-lag 3D pointer, pinch-select & smooth drag",
    description:
      "Touchless spatial cursor driven by 3D hand tracking with deterministic browser-first web parity.",
    categories: ["hands"],
    modelOverrides: { hands: "browser:mediapipe-hands" },
    productionModels: { hands: "browser:mediapipe-hands" },
    actions: ["aim", "select", "pan", "zoom"],
    optionalSubpaths: [],
    studyQuestion: "Do pinch-select and drag actions trigger cleanly without jitter or false fires?",
  },
  {
    id: "tabletop-zones",
    name: "Tabletop Zones & Tripwires",
    tagline: "Interactive 2D zones, tripwires & gated object wake",
    description:
      "Declarative polygon zone + counter tripwire with conditional object wake gate so heavy models sleep at 0% GPU until needed.",
    categories: ["hands", "objects"],
    modelOverrides: {
      hands: "backend:apple-vision-hands",
      objects: "backend:yoloe-26s",
    },
    productionModels: {
      hands: "browser:mediapipe-hands",
      objects: null,
    },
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
    studyQuestion: "Do zone enter/dwell events and tripwire counts fire reliably across real hand footage?",
  },
  {
    id: "relight-depth-ar",
    name: "Relight Depth AR",
    tagline: "WebGPU depth + normal relighting & foreground cutout",
    description:
      "Real-time depth + segmentation shader canvas powered by opt-in @spatial-tracker/sdk/gpu primitives.",
    categories: ["hands", "depth", "segmentation"],
    modelOverrides: {
      hands: "browser:mediapipe-hands",
      depth: "backend:da2-coreml",
      segmentation: "backend:apple-vision-seg",
    },
    productionModels: {
      hands: "browser:mediapipe-hands",
      depth: "browser:depth-anything-v2",
      segmentation: "browser:mediapipe-selfie-seg",
    },
    actions: ["aim"],
    optionalSubpaths: ["/gpu"],
    studyQuestion: "Does depth relighting stay smooth and flicker-free across dark and bright scenes?",
  },
  {
    id: "flow-reactive-gpu",
    name: "Flow-Reactive GPU Canvas",
    tagline: "Optical flow + dense motion driven WebGPU particles",
    description:
      "Motion-reactive WebGPU stage using @spatial-tracker/sdk/gpu binary field textures and optical flow.",
    categories: ["motion", "hands"],
    modelOverrides: {
      motion: "backend:apple-vision-flow",
      hands: "browser:mediapipe-hands",
    },
    productionModels: {
      hands: "browser:mediapipe-hands",
      motion: null,
    },
    actions: [],
    optionalSubpaths: ["/gpu"],
    studyQuestion: "Does optical flow latency stay under 20ms without motion spikes on still frames?",
  },
  {
    id: "avatar-mirror-3d",
    name: "3D Avatar Mirror",
    tagline: "Full-body 3D pose + face blendshapes driving a VRM mirror",
    description:
      "World-grounded 3D humanoid avatar experience importing @spatial-tracker/sdk/avatar cleanly.",
    categories: ["pose", "hands", "face"],
    modelOverrides: {
      pose: "backend:apple-vision-body3d",
      hands: "browser:mediapipe-hands",
      face: "browser:mediapipe-facemesh",
    },
    productionModels: {
      pose: "browser:mediapipe-holistic",
      hands: "browser:mediapipe-hands",
      face: "browser:mediapipe-facemesh",
    },
    actions: [],
    optionalSubpaths: ["/avatar"],
    studyQuestion: "Does full-body pose + face rig alignment stay grounded without limb pops?",
  },
  {
    id: "projector-multiwall",
    name: "Projector Multi-Wall Stage",
    tagline: "Calibrated 3D surface coordinates, keystone & wall slabs",
    description:
      "Physical room installation starter pre-seeded with SpatialCoordinateGraph wall surface + 3D proximity slab zone.",
    categories: ["hands", "pose", "geometry"],
    modelOverrides: {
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
    coordinateGraph: createDefaultCoordinateGraph("default", true),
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
    studyQuestion: "Does calibrated wall touch proximity match physical hand distance within 5 cm?",
  },
  {
    id: "custom-recipe",
    name: "Custom Sandbox Recipe",
    tagline: "Fork your live Sandbox models, zones & gates verbatim",
    description:
      "Carries over your current Sandbox categories, pinned models, serving params, zones, SignalBus chains, and router gates.",
    categories: ["hands"],
    modelOverrides: { hands: "browser:mediapipe-hands" },
    productionModels: { hands: "browser:mediapipe-hands" },
    actions: [],
    optionalSubpaths: [],
    studyQuestion: "Does this custom spatial recipe meet its target accuracy and latency on gold footage?",
  },
];

export function getProjectBlueprint(id: string | null | undefined): SpatialProjectBlueprint | null {
  if (!id) return null;
  const clean = id.trim().toLowerCase();
  return PROJECT_BLUEPRINTS.find((b) => b.id === clean) ?? null;
}

export function suggestBlueprintForStack(
  stackId: string | null | undefined,
  categories: readonly CategoryId[],
): ProjectBlueprintId {
  const sid = (stackId ?? "").toLowerCase();
  if (sid.includes("avatar") || sid.includes("body-swap")) return "avatar-mirror-3d";
  if (sid.includes("depth") || sid.includes("relight")) return "relight-depth-ar";
  if (sid.includes("flow") || sid.includes("motion")) return "flow-reactive-gpu";
  if (sid.includes("projector") || sid.includes("wall")) return "projector-multiwall";
  if (categories.includes("objects")) return "tabletop-zones";
  if (categories.includes("depth") && categories.includes("segmentation")) return "relight-depth-ar";
  if (categories.includes("pose") && categories.includes("face")) return "avatar-mirror-3d";
  return "hand-ui-cursor";
}
