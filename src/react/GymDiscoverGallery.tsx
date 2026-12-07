"use client";

import { useState } from "react";
import {
  ArrowUpRight,
  Compass,
  Cpu,
  Hand,
  Layers,
  ScanEye,
  Shuffle,
  Sparkles,
  UserRound,
  Waves,
} from "lucide-react";
import { findNativeModelsForDimension, getModelsForCategory } from "../core/registry";
import type { CategoryId, RouterEngineDescriptor } from "../protocol";
import { DiscoverCardFigure } from "./DiscoverCardFigure";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export type DiscoverWorkflowId =
  | "teach-object"
  | "spatial-recipe"
  | "train-model"
  | "scope-osc";

export type DiscoverCardTarget =
  | {
      readonly kind: "solo";
      readonly categoryId: CategoryId;
      readonly scenarioId: string;
      readonly dimensionId: string;
    }
  | {
      readonly kind: "stack";
      readonly stackId: string;
    }
  | {
      readonly kind: "workflow";
      readonly workflow: DiscoverWorkflowId;
    };

export interface DiscoverCardSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly gestureHint: string;
  readonly badge?: string;
  readonly target: DiscoverCardTarget;
}

export interface DiscoverGroupSpec {
  readonly id: string;
  readonly filterLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly isNew?: boolean;
  readonly icon: "gpu" | "create" | "hands" | "hands-free" | "objects" | "body-ar";
  readonly cards: readonly DiscoverCardSpec[];
}

export const DISCOVER_GROUPS: readonly DiscoverGroupSpec[] = [
  {
    id: "gpu-live-signals",
    filterLabel: "GPU & OSC",
    title: "GPU Shaders & Live Signals",
    subtitle: "WebGL2 shaders, binary field textures, 60 Hz CHOP oscilloscope & TouchDesigner OSC",
    isNew: true,
    icon: "gpu",
    cards: [
      {
        id: "discover-flow-particles",
        title: "Flow Particle Field",
        description: "Wave your hands to swirl live WebGL2 optical-flow particles and curl vortices.",
        gestureHint: "Wave & swirl · WebGL2 GPU",
        badge: "GPU",
        target: {
          kind: "solo",
          categoryId: "motion",
          scenarioId: "solo-motion-physics",
          dimensionId: "motion:physics",
        },
      },
      {
        id: "discover-depth-relief",
        title: "3D Depth Relief & .PLY",
        description: "Drag to orbit a live WebGL2 3D depth relief mesh and export a .PLY point cloud.",
        gestureHint: "Drag to orbit · .PLY export",
        badge: "GPU",
        target: {
          kind: "solo",
          categoryId: "scene3d",
          scenarioId: "solo-scene3d-relief",
          dimensionId: "scene3d:live-relief",
        },
      },
      {
        id: "discover-relight-ar",
        title: "Real-Light AR & Cutout",
        description: "Match virtual lighting to your room's Kelvin & direction with live depth occlusion.",
        gestureHint: "Depth + Optics + Cutout",
        badge: "GPU",
        target: {
          kind: "stack",
          stackId: "relight-ar",
        },
      },
      {
        id: "discover-scope-osc",
        title: "60Hz Oscilloscope & OSC",
        description: "Inspect live CHOP waveforms with One-Euro/Slope filters and stream UDP OSC.",
        gestureHint: "CHOP Scope · UDP :9000 OSC",
        badge: "OSC",
        target: {
          kind: "workflow",
          workflow: "scope-osc",
        },
      },
    ],
  },
  {
    id: "create-zone-train",
    filterLabel: "Training & Zones",
    title: "Training, Zones & Object Teaching",
    subtitle: "Drop interactive zones & GPU gates, teach props live, or train local Apple Silicon models",
    isNew: true,
    icon: "create",
    cards: [
      {
        id: "discover-spatial-recipe",
        title: "Zones, Tripwires & GPU Gates",
        description: "Drop a desk zone or tripwire in 1 click and wake heavy models only when triggered.",
        gestureHint: "Sandbox · 1-Click Presets",
        badge: "ZONES",
        target: {
          kind: "workflow",
          workflow: "spatial-recipe",
        },
      },
      {
        id: "discover-teach-object",
        title: "Teach Any Custom Object",
        description: "Hold up any real prop, freeze & drag a box to detect it live, or bake a web ONNX model.",
        gestureHint: "Sandbox · Visual Exemplars",
        badge: "TEACH",
        target: {
          kind: "workflow",
          workflow: "teach-object",
        },
      },
      {
        id: "discover-train-custom",
        title: "Train Your Own AI Model",
        description: "Train custom gestures, taught-object classifiers, or YOLO / CoreML ANE detectors locally.",
        gestureHint: "Studies · Local ONNX Trainer",
        badge: "TRAIN",
        target: {
          kind: "workflow",
          workflow: "train-model",
        },
      },
      {
        id: "discover-sky-nav",
        title: "Sky Navigation (Select & Drag)",
        description: "One-pinch star selection and smooth sky panning across 4 zoom tiers (1×–40×).",
        gestureHint: "Pinch tap select · pinch drag pan",
        target: {
          kind: "stack",
          stackId: "sky-navigation",
        },
      },
    ],
  },
  {
    id: "control-hands",
    filterLabel: "Hands",
    title: "Control with Hands",
    subtitle: "Point, pinch, zoom, throw 3D objects, or play finger chords with just your webcam",
    icon: "hands",
    cards: [
      {
        id: "discover-hands-aim",
        title: "Precision Aim & Pinch",
        description: "Move a comfort-box cursor and pinch to click target rings with Heisenberg freeze.",
        gestureHint: "Relaxed hand + pinch",
        target: {
          kind: "solo",
          categoryId: "hands",
          scenarioId: "solo-hands",
          dimensionId: "hands:cursor",
        },
      },
      {
        id: "discover-hands-pan-zoom",
        title: "Pan, Rotate & 2H Zoom",
        description: "Drag beacons 1:1 with a pinch, spread two hands to zoom 1×–100×, and swipe cards.",
        gestureHint: "Pinch drag · 2H spread · swipe",
        target: {
          kind: "solo",
          categoryId: "hands",
          scenarioId: "solo-hands-nav",
          dimensionId: "hands:pan-zoom",
        },
      },
      {
        id: "discover-ar-tabletop",
        title: "Grab & Throw Physics",
        description: "Lock onto your real desk edge and grab, lift, or toss 3D AR objects across the frame.",
        gestureHint: "Pinch grab · velocity throw",
        target: {
          kind: "stack",
          stackId: "ar-tabletop",
        },
      },
      {
        id: "discover-hands-chords",
        title: "5-Finger Chords & Dial",
        description: "Tap thumb-to-finger chord notes, twist your wrist like a knob, and test 7 hand signs.",
        gestureHint: "Finger chords · wrist roll",
        target: {
          kind: "solo",
          categoryId: "hands",
          scenarioId: "solo-hands-chords",
          dimensionId: "hands:chords",
        },
      },
    ],
  },
  {
    id: "hands-free",
    filterLabel: "Hands-Free",
    title: "Hands-Free Control",
    subtitle: "Steer, click, confirm, or fire triggers using eyes, head tilt, nods, or desk knocks",
    icon: "hands-free",
    cards: [
      {
        id: "discover-head-steer",
        title: "Head Tilt & Wink",
        description: "Steer smoothly with deadzoned head tilt and confirm targets with a single-eye wink.",
        gestureHint: "Head tilt + one-eye wink",
        target: {
          kind: "solo",
          categoryId: "face",
          scenarioId: "solo-face-head-steer",
          dimensionId: "face:head-steer",
        },
      },
      {
        id: "discover-eye-gaze",
        title: "Eye Gaze Aiming",
        description: "Look directly at glowing targets with binocular iris tracking and hold still to click.",
        gestureHint: "Eye gaze + dwell hold",
        target: {
          kind: "solo",
          categoryId: "face",
          scenarioId: "solo-face",
          dimensionId: "face:eye-gaze",
        },
      },
      {
        id: "discover-yes-no",
        title: "Yes / No Head Prompts",
        description: "Approve or dismiss interactive prompt cards naturally by nodding YES or shaking NO.",
        gestureHint: "Nod YES · Shake NO",
        target: {
          kind: "solo",
          categoryId: "affect",
          scenarioId: "solo-affect-yesno",
          dimensionId: "affect:yes-no",
        },
      },
      {
        id: "discover-acoustic",
        title: "Snap & Knock Triggers",
        description: "Snap your fingers, clap, or double-knock your desk to fire crisp zero-hands triggers.",
        gestureHint: "Snap · clap · double-knock",
        target: {
          kind: "solo",
          categoryId: "acoustic",
          scenarioId: "solo-acoustic",
          dimensionId: "acoustic:transients",
        },
      },
    ],
  },
  {
    id: "objects-room",
    filterLabel: "Objects & Room",
    title: "React to Objects & Room",
    subtitle: "Turn real desk items into sliders, object switches, depth buttons, or wave-to-swipe decks",
    icon: "objects",
    cards: [
      {
        id: "discover-object-slider",
        title: "Physical Object Slider",
        description: "Click any mug, pen, or phone on your desk and slide it left or right as a 0–100% fader.",
        gestureHint: "Click object + slide",
        target: {
          kind: "solo",
          categoryId: "pointTrack",
          scenarioId: "solo-pointTrack-slider",
          dimensionId: "pointTrack:object-slider",
        },
      },
      {
        id: "discover-objects-trigger",
        title: "Show & Trigger Objects",
        description: "Hold up a phone, cup, book, bottle, or your own taught objects to flip live switches.",
        gestureHint: "Hold object 0.5s",
        target: {
          kind: "solo",
          categoryId: "objects",
          scenarioId: "solo-objects-trigger",
          dimensionId: "objects:show-trigger",
        },
      },
      {
        id: "discover-depth-poke",
        title: "Push-to-Click Depth Wall",
        description: "Reach forward past an invisible live Z-plane glass wall to pop floating depth pads.",
        gestureHint: "Push past Z-wall",
        target: {
          kind: "solo",
          categoryId: "depth",
          scenarioId: "solo-depth-poke",
          dimensionId: "depth:push-click",
        },
      },
      {
        id: "discover-motion-swipe",
        title: "Wave & Loom Brake",
        description: "Flip cards by waving left/right with pure optical flow and lunge forward to brake.",
        gestureHint: "Wave L/R · lunge brake",
        target: {
          kind: "solo",
          categoryId: "motion",
          scenarioId: "solo-motion-swipe",
          dimensionId: "motion:wave-brake",
        },
      },
    ],
  },
  {
    id: "body-ar",
    filterLabel: "Body & AR",
    title: "3D, Body & AR",
    subtitle: "Full-body steering, 3D avatar mirroring, 52 facial muscles, and projector multi-wall rigs",
    icon: "body-ar",
    cards: [
      {
        id: "discover-pose-reach",
        title: "Body Steer & Reach",
        description: "Lean your torso left/right to steer and raise either arm above shoulder height to pop pads.",
        gestureHint: "Lean torso · arm raise",
        target: {
          kind: "solo",
          categoryId: "pose",
          scenarioId: "solo-pose-reach",
          dimensionId: "pose:steer-reach",
        },
      },
      {
        id: "discover-pose-avatar",
        title: "3D Avatar Mirror",
        description: "Drive a world-grounded 55-bone 3D avatar with foot-lock stability and live body actions.",
        gestureHint: "Full-body 3D mirror",
        target: {
          kind: "solo",
          categoryId: "pose",
          scenarioId: "solo-pose-avatar",
          dimensionId: "pose:avatar-3d",
        },
      },
      {
        id: "discover-face-52",
        title: "52 Facial Muscles",
        description: "Watch all 52 ARKit blendshapes, speech visemes, and left/right expression symmetry live.",
        gestureHint: "Smile · wink · brow · puff",
        target: {
          kind: "solo",
          categoryId: "face",
          scenarioId: "solo-face-expressions",
          dimensionId: "face:expressions-52",
        },
      },
      {
        id: "discover-projector-avatar",
        title: "Projector Full-Body Avatar",
        description: "Full-body VRM avatar synced with room geometry and depth for projector wall rigs.",
        gestureHint: "3D Body + Depth + Room",
        target: {
          kind: "stack",
          stackId: "projector-avatar",
        },
      },
    ],
  },
];

export interface GymDiscoverGalleryProps {
  onLaunchSolo: (
    categoryId: CategoryId,
    scenarioId: string,
    preferredModelId?: string | null,
  ) => void;
  onLaunchStack: (stackId: string) => void;
  onLaunchWorkflow?: (workflow: DiscoverWorkflowId) => void;
  onClose: () => void;
}

export interface ResolvedCardReadiness {
  ready: boolean;
  badgeText: string;
  engineLabel: string;
  preferredModelId: string | null;
}

/** Curated 8 showstopper cards featured on the Home Launchpad ("Try Right Now"). */
export const CURATED_HOME_CARD_IDS: readonly string[] = [
  "discover-flow-particles",
  "discover-ar-tabletop",
  "discover-teach-object",
  "discover-depth-relief",
  "discover-spatial-recipe",
  "discover-scope-osc",
  "discover-sky-nav",
  "discover-depth-poke",
];

/** Ordered playlist of live Gym toys cycled by "Next Toy →" in Focus Playground Mode. */
export const CURATED_GYM_PLAYLIST_IDS: readonly string[] = [
  "discover-flow-particles",
  "discover-ar-tabletop",
  "discover-depth-relief",
  "discover-sky-nav",
  "discover-depth-poke",
  "discover-object-slider",
  "discover-hands-chords",
  "discover-head-steer",
  "discover-pose-avatar",
];

export function findDiscoverCardById(cardId: string): DiscoverCardSpec | null {
  for (const grp of DISCOVER_GROUPS) {
    const found = grp.cards.find((c) => c.id === cardId);
    if (found) return found;
  }
  return null;
}

function resolveSoloCardReadiness(
  target: Extract<DiscoverCardTarget, { kind: "solo" }>,
  engines: readonly RouterEngineDescriptor[],
  savedDefaultId: string | undefined,
): ResolvedCardReadiness {
  const nativeAll = findNativeModelsForDimension(target.dimensionId, engines);
  const nativeInCategory = nativeAll.filter((m) => m.modality === target.categoryId);
  const savedIsNativeReady =
    savedDefaultId != null && nativeInCategory.some((m) => m.id === savedDefaultId);
  const bestNative = savedIsNativeReady
    ? nativeInCategory.find((m) => m.id === savedDefaultId) ?? nativeInCategory[0]
    : nativeInCategory[0];

  if (bestNative) {
    return {
      ready: true,
      badgeText: "Ready now",
      engineLabel: getHumanEngineNameById(bestNative.id, engines),
      preferredModelId: bestNative.id,
    };
  }

  const categoryReady = getModelsForCategory(target.categoryId, engines).find((m) => m.available);
  if (categoryReady) {
    return {
      ready: true,
      badgeText: "Ready now",
      engineLabel: getHumanEngineNameById(categoryReady.id, engines),
      preferredModelId: categoryReady.id,
    };
  }

  const offlineNative = getModelsForCategory(target.categoryId, engines)[0];
  return {
    ready: false,
    badgeText: "Not live (:8770)",
    engineLabel: offlineNative
      ? getHumanEngineNameById(offlineNative.id, engines)
      : "Local Hub :8770",
    preferredModelId: null,
  };
}

export function resolveDiscoverCardReadiness(
  card: DiscoverCardSpec,
  ctx: {
    engines: readonly RouterEngineDescriptor[];
    categoryDefaults: Partial<Record<CategoryId, string>>;
    stacks: ReadonlyArray<{ id: string; categories: readonly CategoryId[] }>;
    serviceConnected: boolean;
  },
): ResolvedCardReadiness {
  if (card.target.kind === "workflow") {
    const needsHub = card.target.workflow === "teach-object" || card.target.workflow === "train-model";
    const ready = !needsHub || ctx.serviceConnected;
    return {
      ready,
      badgeText: ready ? "Ready now" : "Needs Hub (:8770)",
      engineLabel:
        card.target.workflow === "spatial-recipe"
          ? "Sandbox Recipe"
          : card.target.workflow === "scope-osc"
            ? "60Hz CHOP + OSC"
            : card.target.workflow === "teach-object"
              ? "YOLOE / Few-Shot"
              : "Apple Silicon Trainer",
      preferredModelId: null,
    };
  }
  if (card.target.kind === "solo") {
    return resolveSoloCardReadiness(
      card.target,
      ctx.engines,
      ctx.categoryDefaults[card.target.categoryId],
    );
  }
  const stackId = card.target.stackId;
  const stack = ctx.stacks.find((s) => s.id === stackId);
  const cats = stack?.categories ?? [];
  const allReady =
    cats.length > 0 &&
    cats.every((catId) => getModelsForCategory(catId, ctx.engines).some((m) => m.available));
  return {
    ready: allReady,
    badgeText: allReady ? "Ready now" : "Not live (:8770)",
    engineLabel: stack ? `${stack.categories.length}-model Stack` : "Multi-model Stack",
    preferredModelId: null,
  };
}

function GroupIcon({ icon }: { icon: DiscoverGroupSpec["icon"] }) {
  switch (icon) {
    case "gpu":
      return <Waves size={13} className="text-[#ff7a2c]" />;
    case "create":
      return <Cpu size={13} className="text-[#ff7a2c]" />;
    case "hands":
      return <Hand size={13} className="text-emerald-300" />;
    case "hands-free":
      return <ScanEye size={13} className="text-sky-300" />;
    case "objects":
      return <Sparkles size={13} className="text-amber-300" />;
    case "body-ar":
      return <UserRound size={13} className="text-violet-300" />;
  }
}

export function GymDiscoverGallery({
  onLaunchSolo,
  onLaunchStack,
  onLaunchWorkflow,
  onClose,
}: GymDiscoverGalleryProps) {
  const tracker = useSpatialTracker();
  const [activeFilter, setActiveFilter] = useState<string>("all");

  const resolveCard = (card: DiscoverCardSpec): ResolvedCardReadiness =>
    resolveDiscoverCardReadiness(card, {
      engines: tracker.engines,
      categoryDefaults: tracker.defaults.categoryDefaults,
      stacks: tracker.defaults.stacks,
      serviceConnected: tracker.serviceConnected,
    });

  const launchCard = (card: DiscoverCardSpec) => {
    const status = resolveCard(card);
    if (card.target.kind === "solo") {
      onLaunchSolo(card.target.categoryId, card.target.scenarioId, status.preferredModelId);
    } else if (card.target.kind === "stack") {
      onLaunchStack(card.target.stackId);
    } else {
      onLaunchWorkflow?.(card.target.workflow);
    }
  };

  let readyCount = 0;
  let totalCount = 0;
  let newCount = 0;
  const readyCards: DiscoverCardSpec[] = [];
  for (const grp of DISCOVER_GROUPS) {
    for (const card of grp.cards) {
      totalCount += 1;
      if (grp.isNew) newCount += 1;
      if (resolveCard(card).ready) {
        readyCount += 1;
        readyCards.push(card);
      }
    }
  }

  const visibleGroups =
    activeFilter === "all"
      ? DISCOVER_GROUPS
      : activeFilter === "new"
        ? DISCOVER_GROUPS.filter((g) => Boolean(g.isNew))
        : DISCOVER_GROUPS.filter((g) => g.id === activeFilter);

  const handleSurpriseMe = () => {
    const pool = readyCards.length > 0 ? readyCards : DISCOVER_GROUPS[0].cards;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) launchCard(pick);
  };

  const renderGroupBlock = (group: DiscoverGroupSpec) => (
    <div key={group.id} className="space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <GroupIcon icon={group.icon} />
          <h3 className="text-[12.5px] font-semibold text-[#e8e8e8]">{group.title}</h3>
          {group.isNew && (
            <span className="rounded-[3px] border border-[#ff7a2c]/45 bg-[#23201e] px-1.5 py-0.25 font-mono text-[9px] font-semibold text-[#ff7a2c]">
              NEW
            </span>
          )}
          <span className="font-mono text-[10px] text-[#666666]">{group.cards.length}</span>
        </div>
        <p className="text-[11px] text-[#777777]">{group.subtitle}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {group.cards.map((card) => {
          const status = resolveCard(card);
          const isStack = card.target.kind === "stack";
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => launchCard(card)}
              className="group flex flex-col justify-between gap-2.5 rounded-[6px] border border-[#333333] bg-[#202020] p-2.5 text-left transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
            >
              {/* Animated Mini Figure Preview */}
              <div className="relative w-full">
                <DiscoverCardFigure cardId={card.id} />
                <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1">
                  {card.badge && (
                    <span className="inline-flex items-center rounded-[3px] border border-[#ff7a2c]/55 bg-[#1d1d1d]/90 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[#ff7a2c] backdrop-blur-sm">
                      {card.badge}
                    </span>
                  )}
                  {isStack && (
                    <span className="inline-flex items-center gap-1 rounded-[3px] border border-[#333333] bg-[#1d1d1d]/90 px-1.5 py-0.5 font-mono text-[9px] text-[#bbbbbb] backdrop-blur-sm">
                      <Layers size={9} />
                      Stack
                    </span>
                  )}
                </div>
                <span
                  className={`pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-[3px] border border-[#2c2c2c] bg-[#1a1a1a]/90 px-1.5 py-0.5 font-mono text-[9.5px] backdrop-blur-sm ${
                    status.ready ? "text-[#7ce2ad]" : "text-amber-200/85"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      status.ready ? "bg-[#32b877]" : "bg-amber-400"
                    }`}
                  />
                  {status.badgeText}
                </span>
              </div>

              {/* Card Title + Concise Copy */}
              <div className="space-y-1 px-0.5">
                <span className="block truncate text-[13px] font-semibold text-[#e8e8e8]">
                  {card.title}
                </span>
                <p className="line-clamp-2 text-[11.5px] leading-relaxed text-[#aaaaaa]">
                  {card.description}
                </p>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between gap-2 border-t border-[#2c2c2c] px-0.5 pt-2 text-[10.5px]">
                <div className="flex min-w-0 items-center gap-1.5 truncate text-[#777777]">
                  <span className="truncate font-medium text-[#bbbbbb]">{card.gestureHint}</span>
                  <span className="text-[#555555]">·</span>
                  <span className="truncate font-mono text-[10px] text-[#777777]">
                    {status.engineLabel}
                  </span>
                </div>
                <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[#888888] transition group-hover:text-[#ff7a2c]">
                  Try
                  <ArrowUpRight size={12} />
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );

  const newVisibleGroups = visibleGroups.filter((g) => Boolean(g.isNew));
  const coreVisibleGroups = visibleGroups.filter((g) => !g.isNew);

  return (
    <section
      aria-label="Discover capabilities"
      className="flex flex-col gap-4 rounded-[6px] border border-[#333333] bg-[#242424] p-4 sm:p-5"
    >
      {/* Header + Surprise Me + Back */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#333333] pb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Compass size={14} className="text-[#ff7a2c]" />
            <h2 className="text-[14px] font-semibold tracking-tight text-[#e8e8e8]">
              Discover what your camera can do
            </h2>
            <span className="font-mono text-[10px] text-[#888888]">
              {readyCount}/{totalCount} ready now
            </span>
          </div>
          <p className="mt-1 text-[12px] text-[#888888]">
            Browse visual previews by category — see what&apos;s new in GPU shaders, OSC, zones &amp; local training, or jump into core perception.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="discover-surprise-btn"
            onClick={handleSurpriseMe}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#ff7a2c]/60 bg-[#23201e] px-3 py-1.5 text-[11px] font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
          >
            <Shuffle size={12} />
            Surprise Me
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-[4px] border border-[#333333] bg-[#202020] px-3 py-1.5 text-[11px] font-medium text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
          >
            Back to Stage
          </button>
        </div>
      </div>

      {/* Category Filter Bar: All | New (8) | Categories */}
      <div role="tablist" aria-label="Filter ideas" className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="discover-filter-all"
          onClick={() => setActiveFilter("all")}
          className={`rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
            activeFilter === "all"
              ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
              : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
          }`}
        >
          All ({totalCount})
        </button>
        <button
          type="button"
          data-testid="discover-filter-new"
          onClick={() => setActiveFilter("new")}
          className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
            activeFilter === "new"
              ? "border-[#ff7a2c] bg-[#ff7a2c] text-[#1d1d1d]"
              : "border-[#ff7a2c]/45 bg-[#23201e] text-[#ff7a2c] hover:border-[#ff7a2c]"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              activeFilter === "new" ? "bg-[#1d1d1d]" : "bg-[#ff7a2c]"
            }`}
          />
          New ({newCount})
        </button>
        <span className="mx-0.5 h-4 w-px bg-[#333333]" aria-hidden="true" />
        {DISCOVER_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            data-testid={`discover-filter-${g.id}`}
            onClick={() => setActiveFilter(g.id)}
            className={`rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition ${
              activeFilter === g.id
                ? "border-[#ff7a2c] bg-[#23201e] text-[#e8e8e8]"
                : "border-[#333333] bg-[#202020] text-[#aaaaaa] hover:border-[#555555] hover:text-[#e8e8e8]"
            }`}
          >
            {g.filterLabel}
          </button>
        ))}
      </div>

      {/* Clearly Separated "New" vs "Core Perception" Sections */}
      <div className="space-y-6">
        {newVisibleGroups.length > 0 && (
          <div className="space-y-5">
            {activeFilter === "all" && (
              <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#ff7a2c]">
                <span>New · GPU Shaders, Zones &amp; Local Training</span>
                <span className="h-px flex-1 bg-[#ff7a2c]/25" />
              </div>
            )}
            {newVisibleGroups.map(renderGroupBlock)}
          </div>
        )}

        {coreVisibleGroups.length > 0 && (
          <div className="space-y-5">
            {activeFilter === "all" && newVisibleGroups.length > 0 && (
              <div className="flex items-center gap-2 pt-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#777777]">
                <span>Core Perception Categories</span>
                <span className="h-px flex-1 bg-[#333333]" />
              </div>
            )}
            {coreVisibleGroups.map(renderGroupBlock)}
          </div>
        )}
      </div>
    </section>
  );
}
