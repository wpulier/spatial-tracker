"use client";

import { ArrowUpRight, Compass, Hand, Layers, ScanEye, Sparkles, UserRound } from "lucide-react";
import { findNativeModelsForDimension, getModelsForCategory } from "../core/registry";
import type { CategoryId, RouterEngineDescriptor } from "../protocol";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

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
    };

export interface DiscoverCardSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly gestureHint: string;
  readonly target: DiscoverCardTarget;
}

export interface DiscoverGroupSpec {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: "hands" | "hands-free" | "objects" | "body-ar";
  readonly cards: readonly DiscoverCardSpec[];
}

export const DISCOVER_GROUPS: readonly DiscoverGroupSpec[] = [
  {
    id: "control-hands",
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
        description: "Drag beacons 1:1 with a pinch, spread two hands to zoom 1×–100×, and swipe away cards.",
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
        description: "Hold up a phone, cup, book, bottle, or custom typed item to flip live switches.",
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
        description: "Flip cards by waving left/right with pure optical flow and lunge forward to emergency brake.",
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
    title: "3D, Body & AR",
    subtitle: "Full-body steering, 3D avatar mirroring, 52 facial muscles, and real-light AR compositing",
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
        id: "discover-relight-ar",
        title: "Real-Light AR & Cutout",
        description: "Match virtual lighting to your room's Kelvin & direction with live person cutout occlusion.",
        gestureHint: "Depth + Optics + Cutout",
        target: {
          kind: "stack",
          stackId: "relight-ar",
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
  onClose: () => void;
}

interface ResolvedCardReadiness {
  ready: boolean;
  badgeText: string;
  engineLabel: string;
  preferredModelId: string | null;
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

  // Fallback check: is any model in this category available (e.g. derived/browser)?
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

function GroupIcon({ icon }: { icon: DiscoverGroupSpec["icon"] }) {
  switch (icon) {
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
  onClose,
}: GymDiscoverGalleryProps) {
  const tracker = useSpatialTracker();

  const resolveCard = (card: DiscoverCardSpec): ResolvedCardReadiness => {
    if (card.target.kind === "solo") {
      return resolveSoloCardReadiness(
        card.target,
        tracker.engines,
        tracker.defaults.categoryDefaults[card.target.categoryId],
      );
    }
    const stackId = card.target.stackId;
    const stack = tracker.defaults.stacks.find((s) => s.id === stackId);
    const cats = stack?.categories ?? [];
    const allReady =
      cats.length > 0 &&
      cats.every((catId) => getModelsForCategory(catId, tracker.engines).some((m) => m.available));
    return {
      ready: allReady,
      badgeText: allReady ? "Ready now" : "Not live (:8770)",
      engineLabel: stack ? `${stack.categories.length}-model Stack` : "Multi-model Stack",
      preferredModelId: null,
    };
  };

  let readyCount = 0;
  let totalCount = 0;
  for (const grp of DISCOVER_GROUPS) {
    for (const card of grp.cards) {
      totalCount += 1;
      if (resolveCard(card).ready) readyCount += 1;
    }
  }

  return (
    <section
      aria-label="Discover capabilities"
      className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#0B0E17] p-4 sm:p-5"
    >
      {/* Calm monochrome header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Compass size={15} className="text-white/85" />
            <h2 className="text-[15px] font-semibold tracking-tight text-white">
              Discover what your camera can do
            </h2>
            <span className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-white/60">
              {readyCount}/{totalCount} ready now
            </span>
          </div>
          <p className="mt-1 text-[12px] text-white/55">
            Pick an outcome below — Studio automatically activates the best live model and controls with zero setup.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1.5 text-[11.5px] font-medium text-white/80 transition hover:bg-white/[0.10] hover:text-white"
        >
          Back to Stage
        </button>
      </div>

      {/* 4 human-intent sections */}
      <div className="space-y-5">
        {DISCOVER_GROUPS.map((group) => (
          <div key={group.id} className="space-y-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2">
                <GroupIcon icon={group.icon} />
                <h3 className="text-[12.5px] font-semibold text-white">{group.title}</h3>
              </div>
              <p className="text-[11px] text-white/45">{group.subtitle}</p>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {group.cards.map((card) => {
                const status = resolveCard(card);
                const isStack = card.target.kind === "stack";
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => {
                      if (card.target.kind === "solo") {
                        onLaunchSolo(
                          card.target.categoryId,
                          card.target.scenarioId,
                          status.preferredModelId,
                        );
                      } else {
                        onLaunchStack(card.target.stackId);
                      }
                    }}
                    className="group flex flex-col justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-[#07090F] p-3.5 text-left transition hover:border-white/22 hover:bg-white/[0.04]"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-white">
                            {card.title}
                          </span>
                          {isStack && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] font-medium text-white/65">
                              <Layers size={9} />
                              Stack
                            </span>
                          )}
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            status.ready
                              ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-300"
                              : "border-amber-400/25 bg-amber-500/10 text-amber-200/85"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              status.ready ? "bg-emerald-400" : "bg-amber-400"
                            }`}
                          />
                          {status.badgeText}
                        </span>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-white/55">
                        {card.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-white/[0.05] pt-2 text-[10.5px]">
                      <div className="flex min-w-0 items-center gap-1.5 truncate text-white/45">
                        <span className="truncate font-medium text-white/70">
                          {card.gestureHint}
                        </span>
                        <span className="text-white/25">·</span>
                        <span className="truncate font-mono text-[10px] text-white/40">
                          {status.engineLabel}
                        </span>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-white/60 transition group-hover:text-white">
                        Try
                        <ArrowUpRight size={12} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
