"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Box,
  Camera,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Film,
  Grid3X3,
  Layers,
  MapPin,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Moon,
  Play,
  Radio,
  RotateCcw,
  Search,
  SquareDashed,
  Video,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { GymScenarioPlugin, StageBackdropMode } from "../core/plugin-types";
import { getDimensionByScenarioId } from "../core/registry";
import { getOrFallbackGymScenario } from "../gym";
import { drawArenaBackdropGrid, drawSpatialReticle, projectCover } from "../gym/helpers";
import {
  type GauntletSnapshot,
  GymEvaluator,
  type GymScorecard,
} from "../processors/gym-evaluator";
import type { MattingBackdropMode } from "../processors/scenarios-multimodal";
import {
  ALL_MODALITIES,
  type CategoryId,
  type GestureDiagnostics,
  type SpatialFrame,
  type SpatialGestureKind,
} from "../protocol";
import { ActiveGesturePill } from "./ActiveGesturePill";
import { AvatarMirror3DStage } from "./AvatarMirror3DStage";
import { BlackmagicConnectCard } from "./BlackmagicConnectCard";
import { GpuScenarioStage, resolveStudioGpuStageKind } from "./GpuScenarioStage";
import { getHumanEngineNameById } from "./human-labels";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { drawGestureConnection } from "./overlays/gesture-connection-overlay";
import { useSpatialTracker } from "./provider";
import { SpatialOverlayCanvas, type SpatialOverlayCaptureRefs } from "./SpatialOverlayCanvas";
import { SessionRecordControl } from "./datasets/SessionRecordControl";

export interface VerdictRedFlashMap {
  [gesture: string]: { kind: "red-false" | "red-hijacked"; detail: string } | undefined;
}

export interface StageTelemetrySnapshot {
  activeGesture: SpatialGestureKind;
  diagnostics: GestureDiagnostics | null;
  walkDepthNorm: number;
  grabActive: boolean;
  gauntlet: GauntletSnapshot;
  scorecard: GymScorecard;
  redFlashes: VerdictRedFlashMap;
  scenarioStatusLine: string;
}

export interface ValidationHeroStageProps {
  scenarioId: string;
  backdropMode: StageBackdropMode;
  onChangeBackdropMode: (mode: StageBackdropMode) => void;
  customCategoryId?: CategoryId;
  intendedGesture?: SpatialGestureKind | null;
  activeScenarioSlot?: "A" | "B" | "C" | null;
  onSelectScenarioSlot?: (slot: "A" | "B" | "C") => void;
  onTelemetryUpdate?: (snap: StageTelemetrySnapshot) => void;
  onMarkFeltWrong?: () => void;
  resetSignal?: number;
  /** Optional integrated view tabs rendered in the top-left of the stage header */
  viewTabs?: ReactNode;
  /** Optional slim banner rendered directly below the stage header (e.g. non-native model hint) */
  viewBanner?: ReactNode;
  /** Optional embedded stage footer attached seamlessly inside the same card */
  footer?: ReactNode;
  /** Optional quick-launch pills shown underneath the standby camera buttons */
  standbyQuickActions?: ReactNode;
  /** Optional jump callback when a dual-stream test capture finishes saving to Untagged */
  onOpenDataset?: (datasetId: string) => void;
}

/**
 * Slim 60fps Gym Stage Host:
 * Delegates all scenario simulation & canvas rendering to modular `GymScenarioPlugin` instances.
 */
export function ValidationHeroStage({
  scenarioId,
  backdropMode,
  onChangeBackdropMode,
  customCategoryId,
  intendedGesture = null,
  onSelectScenarioSlot,
  onTelemetryUpdate,
  onMarkFeltWrong,
  resetSignal = 0,
  viewTabs,
  viewBanner,
  footer,
  standbyQuickActions,
  onOpenDataset,
}: ValidationHeroStageProps) {
  const tracker = useSpatialTracker();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCaptureRefs = useRef<SpatialOverlayCaptureRefs | null>(null);
  const [pipHidden, setPipHidden] = useState(false);
  const [tableLocked, setTableLocked] = useState(false);
  const [mattingBackdrop, setMattingBackdrop] = useState<MattingBackdropMode>("live-tint");
  const promptsJoined = tracker.config.calibration.openVocabPrompts.join(", ");
  const [promptDraftOverride, setPromptDraftOverride] = useState<{ base: string; value: string } | null>(null);
  const promptDraft =
    promptDraftOverride && promptDraftOverride.base === promptsJoined
      ? promptDraftOverride.value
      : promptsJoined;
  const setPromptDraft = (val: string) =>
    setPromptDraftOverride({ base: promptsJoined, value: val });
  const [promptOpen, setPromptOpen] = useState(true);
  const [promptAutoSwitchNotice, setPromptAutoSwitchNotice] = useState<string | null>(null);
  const [groundingDraft, setGroundingDraft] = useState(
    () => tracker.config.calibration.groundingPrompt ?? "point to the phone",
  );
  const [localResetTick, setLocalResetTick] = useState(0);
  const [audioSynthEnabled, setAudioSynthEnabled] = useState(false);
  const [wireframeEnabled, setWireframeEnabled] = useState(false);
  const [gpuStageAvailable, setGpuStageAvailable] = useState(true);
  const [gpuStageEnabled, setGpuStageEnabled] = useState(true);
  const gpuStageKind = resolveStudioGpuStageKind(scenarioId);
  const useGpuStage = Boolean(gpuStageKind && gpuStageEnabled && gpuStageAvailable);
  const useGpuStageRef = useRef(useGpuStage);
  const [depthSliceNear, setDepthSliceNear] = useState(0.25);
  const [depthSliceFar, setDepthSliceFar] = useState(0.75);
  const [depthPokeDelta, setDepthPokeDelta] = useState(0.14);
  const [exemplarMode, setExemplarMode] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const orbitYawRef = useRef(0);
  const orbitPitchRef = useRef(-8);
  const draggingOrbitRef = useRef<{ x: number; y: number } | null>(null);
  const audioSynthRef = useRef(false);
  const wireframeRef = useRef(false);
  const depthSliceRef = useRef<[number, number]>([0.25, 0.75]);
  const depthPokeDeltaRef = useRef(0.14);
  const depthPokeRecalSeqRef = useRef(0);
  const stageClickPtRef = useRef<{ x: number; y: number } | null>(null);
  const stageClickSeqRef = useRef(0);
  const exportTriggerSeqRef = useRef(0);

  const plugin = useMemo<GymScenarioPlugin<unknown>>(
    () => getOrFallbackGymScenario(scenarioId),
    [scenarioId],
  );
  const pluginRef = useRef(plugin);
  const stateMapRef = useRef<Map<string, unknown>>(new Map());
  const backdropRef = useRef(backdropMode);
  const customCategoryRef = useRef(customCategoryId);
  const intendedRef = useRef(intendedGesture);
  const tableLockedRef = useRef(tableLocked);
  const mattingBackdropRef = useRef<MattingBackdropMode>(mattingBackdrop);
  const vlmAnswerRef = useRef<string | null>(tracker.vlmAnswer);
  const darkBoostRef = useRef(tracker.config.calibration.darkRoomBoost);
  const mirrorXRef = useRef(tracker.config.calibration.mirrorX);
  const previewSourceRef = useRef<HTMLVideoElement | HTMLCanvasElement | null>(tracker.previewSource);
  const onTelemetryRef = useRef(onTelemetryUpdate);
  const gymRef = useRef(new GymEvaluator());
  const lastFrameMsRef = useRef(0);
  const lastHudPushMsRef = useRef(0);

  useEffect(() => {
    pluginRef.current = plugin;
    if (plugin.id === "stack-clumsy-gauntlet") {
      gymRef.current.resetGauntlet(performance.now());
    } else {
      gymRef.current.stopGauntlet();
    }
  }, [plugin]);

  // Demand-driven wire/performance gating: subscribe ONLY to heavy secondary signals required by active lens
  // using a dedicated scope so manual ModelSignalsXRay pins are preserved seamlessly!
  const setAutoRequestedSignalsFn = tracker.setAutoRequestedSignals;
  useEffect(() => {
    const dim = getDimensionByScenarioId(plugin.id);
    const needed = new Set<string>([
      ...(plugin.requestedSignals ?? []),
      ...(dim?.requestedSignals ?? []),
    ]);
    if (wireframeEnabled) needed.add("faceMesh478");
    setAutoRequestedSignalsFn("gym-stage", Array.from(needed));
    return () => {
      setAutoRequestedSignalsFn("gym-stage", []);
    };
  }, [plugin.id, plugin.requestedSignals, wireframeEnabled, setAutoRequestedSignalsFn]);

  useEffect(() => {
    audioSynthRef.current = audioSynthEnabled;
  }, [audioSynthEnabled]);

  useEffect(() => {
    wireframeRef.current = wireframeEnabled;
  }, [wireframeEnabled]);

  useEffect(() => {
    useGpuStageRef.current = useGpuStage;
  }, [useGpuStage]);

  useEffect(() => {
    depthSliceRef.current = [Math.min(depthSliceNear, depthSliceFar), Math.max(depthSliceNear, depthSliceFar)];
  }, [depthSliceNear, depthSliceFar]);

  useEffect(() => {
    depthPokeDeltaRef.current = depthPokeDelta;
  }, [depthPokeDelta]);

  useEffect(() => {
    backdropRef.current = backdropMode;
  }, [backdropMode]);

  useEffect(() => {
    customCategoryRef.current = customCategoryId;
  }, [customCategoryId]);

  useEffect(() => {
    intendedRef.current = intendedGesture;
  }, [intendedGesture]);

  useEffect(() => {
    tableLockedRef.current = tableLocked;
  }, [tableLocked]);

  useEffect(() => {
    mattingBackdropRef.current = mattingBackdrop;
  }, [mattingBackdrop]);

  useEffect(() => {
    vlmAnswerRef.current = tracker.vlmAnswer;
  }, [tracker.vlmAnswer]);

  useEffect(() => {
    darkBoostRef.current = tracker.config.calibration.darkRoomBoost;
    mirrorXRef.current = tracker.config.calibration.mirrorX;
  }, [tracker.config.calibration.darkRoomBoost, tracker.config.calibration.mirrorX]);

  useEffect(() => {
    previewSourceRef.current = tracker.previewSource;
  }, [tracker.previewSource]);

  useEffect(() => {
    onTelemetryRef.current = onTelemetryUpdate;
  }, [onTelemetryUpdate]);

  useEffect(() => {
    stateMapRef.current.clear();
    gymRef.current.reset();
    if (pluginRef.current.id !== "stack-clumsy-gauntlet") {
      gymRef.current.stopGauntlet();
    }
  }, [resetSignal, localResetTick]);

  // Optional keyboard shortcuts inside the Gym
  useEffect(() => {
    if (!onMarkFeltWrong && !onSelectScenarioSlot) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
      ) {
        return;
      }
      if ((e.key === "f" || e.key === "F") && onMarkFeltWrong) {
        e.preventDefault();
        onMarkFeltWrong();
      } else if (e.key === "1" && onSelectScenarioSlot) {
        onSelectScenarioSlot("A");
      } else if (e.key === "2" && onSelectScenarioSlot) {
        onSelectScenarioSlot("B");
      } else if (e.key === "3" && onSelectScenarioSlot) {
        onSelectScenarioSlot("C");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onMarkFeltWrong, onSelectScenarioSlot]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const drawFrame = (frame: SpatialFrame) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(rect.width * dpr);
      const ph = Math.round(rect.height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const now = frame.timestampMs || performance.now();
      const dtSec =
        lastFrameMsRef.current > 0
          ? Math.min(0.06, Math.max(0.005, (now - lastFrameMsRef.current) / 1000))
          : 0.016;
      lastFrameMsRef.current = now;

      const activePlugin = pluginRef.current;
      let scenarioState = stateMapRef.current.get(activePlugin.id);
      if (scenarioState === undefined) {
        scenarioState = activePlugin.createState();
        stateMapRef.current.set(activePlugin.id, scenarioState);
      }

      const evalRes = gymRef.current.recordFrame(
        frame,
        activePlugin.id === "stack-clumsy-gauntlet" ? null : intendedRef.current,
      );

      const stepRes = activePlugin.step(scenarioState, frame, {
        dtSec,
        nowMs: now,
        tableLocked: tableLockedRef.current,
        mattingBackdrop: mattingBackdropRef.current,
        darkRoomBoost: darkBoostRef.current,
        gauntlet: evalRes.gauntlet,
        scorecardGrade: evalRes.scorecard.grade,
        vlmAnswer: vlmAnswerRef.current,
        customCategoryId: customCategoryRef.current,
        orbitYawDeg: orbitYawRef.current,
        orbitPitchDeg: orbitPitchRef.current,
        audioSynthEnabled: audioSynthRef.current,
        wireframeEnabled: wireframeRef.current,
        depthSliceRange: depthSliceRef.current,
        depthPokeDelta: depthPokeDeltaRef.current,
        depthPokeRecalSeq: depthPokeRecalSeqRef.current,
        stageClickPt: stageClickPtRef.current,
        stageClickSeq: stageClickSeqRef.current,
        exportTriggerSeq: exportTriggerSeqRef.current,
        previewSource: previewSourceRef.current,
        mirrorX: mirrorXRef.current,
      });

      if (stepRes.hitContext) {
        tracker.setArenaHitContext(stepRes.hitContext);
      }

      const isAr = backdropRef.current === "ar-camera";
      const w = rect.width;
      const h = rect.height;
      const srcW = frame.source.width || 1280;
      const srcH = frame.source.height || 720;
      const viewport = {
        width: w,
        height: h,
        srcWidth: srcW,
        srcHeight: srcH,
        isAr,
        toPt: (nx: number, ny: number) => projectCover(nx, ny, w, h, srcW, srcH, isAr),
      };

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (isAr || activePlugin.useAvatar3DStage || useGpuStageRef.current) {
        ctx.clearRect(0, 0, w, h);
      } else {
        drawArenaBackdropGrid(ctx, w, h);
      }

      if (!useGpuStageRef.current) {
        activePlugin.render(ctx, scenarioState, frame, viewport);
      }

      if (
        frame.controls.connection &&
        (!activePlugin.hideGlobalReticle ||
          Boolean(activePlugin.relevantActions && activePlugin.relevantActions.length > 0))
      ) {
        drawGestureConnection(ctx, frame.controls.connection, w, h, {
          toPt: isAr ? viewport.toPt : undefined,
          skyAnchorNorm: !isAr ? (frame.controls.pointer ?? { x: 0.5, y: 0.5 }) : null,
        });
      }

      if (!activePlugin.hideGlobalReticle) {
        drawSpatialReticle(ctx, frame, viewport, Boolean(activePlugin.arHandPinchReticle));
      }
      ctx.restore();

      // Throttled ~4 Hz telemetry push (zero per-frame React re-renders)
      if (onTelemetryRef.current && now - lastHudPushMsRef.current >= 210) {
        lastHudPushMsRef.current = now;
        const redFlashes: VerdictRedFlashMap = {};
        for (const g of [
          "idle",
          "point",
          "pinch-tap",
          "grab-pan",
          "two-hand-scale",
          "open-palm",
        ] as SpatialGestureKind[]) {
          const rf = gymRef.current.getActiveRedFlash(g, now);
          if (rf) redFlashes[g] = rf;
        }
        onTelemetryRef.current({
          activeGesture: frame.controls.gesture,
          diagnostics: frame.controls.diagnostics ?? null,
          walkDepthNorm: frame.controls.walkDepthNorm ?? 0,
          grabActive: Boolean(frame.controls.grabActive),
          gauntlet: evalRes.gauntlet,
          scorecard: evalRes.scorecard,
          redFlashes,
          scenarioStatusLine: stepRes.statusLine,
        });
      }
    };

    const unsub = tracker.channel.subscribe(drawFrame);
    drawFrame(tracker.channel.getLatestFrame());
    return unsub;
  }, [tracker]);

  const isArBackdrop = backdropMode === "ar-camera";
  const tools = plugin.stageTools ?? [];
  const hasTool = (id: (typeof tools)[number]) => tools.includes(id);

  // Clean-room layer mask derived from the plugin's declared overrides
  const cleanStageLayers = {
    ...tracker.config.layers,
    camera: true,
    gazeTarget: false,
    depth: false,
    edges: false,
    lines: false,
    flow: false,
    points: false,
    segmentation: false,
    mattingCutout: plugin.id === "solo-segmentation" && mattingBackdrop !== "live-tint",
    subjects: false,
    objects: false,
    ocr: false,
    fiducials: false,
    horizon3d: false,
    ...(plugin.stageLayerOverrides ?? {}),
  };
  if (plugin.id === "stack-depth-brush" && tracker.config.layers.depth) {
    cleanStageLayers.depth = true;
  }
  const pluginDrawsSubjects =
    plugin.id === "solo-subjects" || plugin.id === "solo-subjects-radar";
  const pluginDrawsObjects =
    plugin.id === "solo-objects" || plugin.id === "solo-objects-6dof-wand";
  const pluginDrawsMotionPoints = plugin.id === "solo-motion-physics";
  const arBackdropLayers = {
    ...cleanStageLayers,
    reticle: false,
    gestureConnections: false,
    ...(pluginDrawsSubjects ? { subjects: false } : {}),
    ...(pluginDrawsObjects ? { objects: false } : {}),
    ...(pluginDrawsMotionPoints ? { points: false } : {}),
  };

  const relevantCats =
    plugin.categories.length > 0
      ? plugin.categories
      : customCategoryId
        ? [customCategoryId]
        : [];

  const enabledModalities = ALL_MODALITIES.filter((m) => tracker.config.router[m]?.enabled);
  const liveActiveIds = enabledModalities
    .map((m) => tracker.summary.activeEngines[m] ?? tracker.config.router[m].primaryEngineId)
    .filter((id): id is string => Boolean(id));
  const pipModelLabel =
    enabledModalities.length === 1
      ? getHumanEngineNameById(liveActiveIds[0] ?? "", tracker.engines)
      : enabledModalities.length === 0
        ? "No model"
        : `${enabledModalities.length} models`;

  const showHandComfortBox =
    tracker.activeUxProfile.pointerMapping === "comfort-box" &&
    tracker.config.router.hands.enabled &&
    tracker.activeUxProfile.bindings.aim !== "eye-gaze" &&
    tracker.activeUxProfile.bindings.aim !== "head-steer";

  const showCenterFaceTool =
    hasTool("center-head") ||
    (plugin.categories.includes("face") &&
      (tracker.activeUxProfile.bindings.aim === "head-steer" ||
        tracker.activeUxProfile.bindings.aim === "eye-gaze"));

  const objectsModelId =
    tracker.config.router.objects?.primaryEngineId ??
    tracker.defaults.categoryDefaults.objects ??
    "";
  const objectsRouting = tracker.summary.routingStatus.objects;
  const isOpenVocabModel =
    objectsModelId === "backend:yoloe-26" || objectsModelId === "backend:yoloe-26m";
  const appliedObjPrompts = Array.isArray(objectsRouting?.appliedParams?.openVocabPrompts)
    ? (objectsRouting.appliedParams.openVocabPrompts as string[])
    : [];
  const requestedObjPrompts = tracker.config.calibration.openVocabPrompts;
  const promptsSynced =
    isOpenVocabModel &&
    appliedObjPrompts.length > 0 &&
    appliedObjPrompts.join("|") === requestedObjPrompts.join("|");
  const yoloeAvailable = Boolean(
    tracker.engines.find((e) => e.id === "backend:yoloe-26" && e.available) ||
      tracker.engines.find((e) => e.id === "backend:yoloe-26m" && e.available),
  );
  const preferredYoloeId = tracker.engines.find((e) => e.id === "backend:yoloe-26" && e.available)
    ? "backend:yoloe-26"
    : "backend:yoloe-26m";

  const applyObjectPrompts = (rawText: string) => {
    const parsed = rawText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length === 0) return;
    if (!isOpenVocabModel && yoloeAvailable) {
      tracker.switchSessionModel("objects", preferredYoloeId);
      setPromptAutoSwitchNotice("Switched to YOLOE-26 Open for custom prompts");
      window.setTimeout(() => setPromptAutoSwitchNotice(null), 3200);
    }
    tracker.updateCalibration({ openVocabPrompts: parsed });
  };

  return (
    <div className="rounded-[6px] border border-[#333333] bg-[#1d1d1d]">
      {/* SINGLE-ROW UNIFIED STAGE HEADER (locked single-row height — zero vertical bounce on gesture updates) */}
      <div className="flex min-h-[42px] flex-nowrap items-center justify-between gap-2 rounded-t-[5px] border-b border-[#2c2c2c] bg-[#242424] px-3 py-1.5">
        <div className="flex min-w-0 shrink items-center gap-2 overflow-hidden">
          {viewTabs ? (
            viewTabs
          ) : (
            <div className="flex shrink-0 items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 py-1 text-[11px]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#32b877]" />
              <span className="whitespace-nowrap font-semibold text-[#e8e8e8]">{plugin.shortTitle}</span>
            </div>
          )}

          <ActiveGesturePill
            variant="inline"
            perceptionOnly={!(plugin.relevantActions && plugin.relevantActions.length > 0)}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-[4px] border border-[#333333] bg-[#1c1c1c] p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => onChangeBackdropMode("canvas-pip")}
              className={`inline-flex items-center gap-1 rounded-[3px] px-2 py-0.5 font-medium transition ${
                !isArBackdrop ? "bg-[#333333] text-[#e8e8e8]" : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Layers size={10} />
              Canvas
            </button>
            <button
              type="button"
              onClick={() => onChangeBackdropMode("ar-camera")}
              className={`inline-flex items-center gap-1 rounded-[3px] px-2 py-0.5 font-medium transition ${
                isArBackdrop ? "bg-[#ff7a2c] font-semibold text-[#1d1d1d]" : "text-[#888888] hover:text-[#e8e8e8]"
              }`}
            >
              <Camera size={10} />
              Live AR
            </button>
          </div>
          {showCenterFaceTool && (
            <button
              type="button"
              onClick={() => tracker.calibrateNeutral(650, 550)}
              title="Click, then look at the center of the stage during the brief countdown to zero eye/head aim"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                tracker.neutralCalibrating
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-100"
                  : "border-sky-400/35 bg-sky-500/12 text-sky-100 hover:bg-sky-500/24"
              }`}
            >
              <Crosshair size={10} />
              {tracker.neutralCalibrating
                ? tracker.neutralCalibrationProgress < 0.45
                  ? "Look at center…"
                  : `Centering ${Math.round(((tracker.neutralCalibrationProgress - 0.45) / 0.55) * 100)}%…`
                : tracker.activeUxProfile.bindings.aim === "eye-gaze"
                  ? "Center Eyes"
                  : "Center Head"}
            </button>
          )}

          {hasTool("matting-backdrop") && (
            <div className="flex items-center gap-0.5 rounded-[4px] border border-[#333333] bg-[#1c1c1c] p-0.5 text-[9.5px]">
              {(
                [
                  { id: "live-tint", label: "Tint" },
                  { id: "checker", label: "Checker" },
                  { id: "studio-blue", label: "Studio" },
                  { id: "neon-grid", label: "Grid" },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setMattingBackdrop(b.id)}
                  className={`rounded px-1.5 py-0.5 font-medium transition ${
                    mattingBackdrop === b.id
                      ? "bg-fuchsia-400 text-[#05080D]"
                      : "text-white/60 hover:text-white"
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          )}

          {hasTool("objects-prompt") && (
            <button
              type="button"
              onClick={() => setPromptOpen((v) => !v)}
              className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                promptOpen
                  ? "border-orange-400/50 bg-orange-500/20 text-orange-100"
                  : "border-white/12 bg-white/[0.05] text-white/75 hover:text-white"
              }`}
            >
              Prompts
            </button>
          )}

          {hasTool("ask-ai") && (
            <button
              type="button"
              disabled={tracker.vlmLoading}
              onClick={() => void tracker.queryVlm()}
              className="inline-flex items-center gap-1 rounded-lg border border-pink-400/40 bg-pink-500/15 px-2 py-1 text-[10px] font-semibold text-pink-100 hover:bg-pink-500/25 disabled:opacity-50"
            >
              <MessageSquare size={10} />
              {tracker.vlmLoading ? "Asking…" : "Ask AI"}
            </button>
          )}

          {hasTool("point-track-seed") && tracker.config.calibration.trackSeedPoint && (
            <button
              type="button"
              onClick={() => void tracker.seedPointTrack(0.5, 0.5, { clear: true })}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-100 hover:bg-emerald-500/25"
            >
              <MapPin size={10} />
              Clear Pin
            </button>
          )}

          {hasTool("capture-3d") && (
            <button
              type="button"
              disabled={tracker.scene3dLoading}
              onClick={() => {
                orbitYawRef.current = 0;
                orbitPitchRef.current = -8;
                void tracker.captureScene3d();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-purple-400/45 bg-purple-500/20 px-2.5 py-1 text-[10px] font-semibold text-purple-100 hover:bg-purple-500/30 disabled:opacity-50"
            >
              <Box size={10} />
              {tracker.scene3dLoading ? "Capturing 3D…" : "Capture 3D"}
            </button>
          )}

          {hasTool("mic-vad") && (
            <button
              type="button"
              onClick={() =>
                tracker.audioVadActive ? tracker.stopAudioVad() : void tracker.startAudioVad()
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                tracker.audioVadActive
                  ? "border-lime-400/50 bg-lime-500/20 text-lime-100"
                  : "border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/12"
              }`}
            >
              {tracker.audioVadActive ? <Mic size={10} /> : <MicOff size={10} />}
              {tracker.audioVadActive ? "Mic VAD ON" : "Enable Mic"}
            </button>
          )}

          {hasTool("dark-boost") && (
            <button
              type="button"
              onClick={() =>
                tracker.updateCalibration({
                  darkRoomBoost: !tracker.config.calibration.darkRoomBoost,
                })
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                tracker.config.calibration.darkRoomBoost
                  ? "border-amber-400/50 bg-amber-500/20 text-amber-100"
                  : "border-white/12 bg-white/[0.05] text-white/75 hover:text-white"
              }`}
            >
              <Moon size={10} />
              {tracker.config.calibration.darkRoomBoost ? "Boost ON" : "Boost OFF"}
            </button>
          )}

          {hasTool("audio-synth") && (
            <button
              type="button"
              onClick={() => setAudioSynthEnabled((v) => !v)}
              title="Opt-in WebAudio synth tones for chords & audio radar (default OFF)"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                audioSynthEnabled
                  ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-100"
                  : "border-white/12 bg-white/[0.05] text-white/70 hover:text-white"
              }`}
            >
              {audioSynthEnabled ? <Volume2 size={10} /> : <VolumeX size={10} />}
              {audioSynthEnabled ? "Sound ON" : "Sound OFF"}
            </button>
          )}

          {hasTool("wireframe-toggle") && (
            <button
              type="button"
              onClick={() => setWireframeEnabled((v) => !v)}
              title="Subscribe full 478-pt relit wireframe mesh"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold transition ${
                wireframeEnabled
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-100"
                  : "border-white/12 bg-white/[0.05] text-white/75 hover:text-white"
              }`}
            >
              <Grid3X3 size={10} />
              {wireframeEnabled ? "478 Wire ON" : "478 Wire"}
            </button>
          )}

          {hasTool("exemplar-box") && (
            <button
              type="button"
              onClick={() => {
                if (exemplarMode) {
                  setExemplarMode(false);
                  void tracker.setObjectExemplar(null);
                } else {
                  setExemplarMode(true);
                }
              }}
              title="Click any object on stage for a quick temporary YOLOE lock (use Sandbox → Teach Object to save to a project pack)"
              className={`inline-flex items-center gap-1 rounded-[4px] border px-2 py-1 text-[10px] font-semibold transition ${
                exemplarMode
                  ? "border-[#ff7a2c] bg-[#23201e] text-[#ff7a2c]"
                  : "border-[#333333] bg-[#202020] text-[#cccccc] hover:border-[#555555] hover:text-[#e8e8e8]"
              }`}
            >
              <SquareDashed size={10} />
              {exemplarMode ? "Click Object on Stage" : "Pick Object"}
            </button>
          )}

          {hasTool("copy-export") && (
            <button
              type="button"
              onClick={() => {
                exportTriggerSeqRef.current += 1;
                const latest = tracker.channel.getLatestFrame();
                if (plugin.id === "solo-scene3d" || plugin.id === "solo-scene3d-relief") {
                  void tracker.exportScene3dPly().then((res) => {
                    if (res.ok && res.ply) {
                      const blob = new Blob([res.ply], { type: "text/plain" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = res.filename || "scene3d-cloud.ply";
                      a.click();
                      URL.revokeObjectURL(url);
                      setExportNotice(`Exported ${res.pointCount ?? 0} pts (.PLY)`);
                    } else {
                      setExportNotice(res.error ?? "PLY export unavailable");
                    }
                    window.setTimeout(() => setExportNotice(null), 2200);
                  });
                } else {
                  const ocrText =
                    latest.semantics?.ocrBlocks?.map((b) => b.text).join("\n") ||
                    latest.wildlifeDocs?.tables?.map((t) => t.map((r) => r.join(",")).join("\n")).join("\n\n") ||
                    latest.semantics?.vlmAnswer ||
                    JSON.stringify(latest.activeEngines);
                  if (typeof navigator !== "undefined" && navigator.clipboard && ocrText) {
                    void navigator.clipboard.writeText(ocrText);
                  }
                  setExportNotice("Copied live data");
                  window.setTimeout(() => setExportNotice(null), 1800);
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2 py-1 text-[10px] font-medium text-white/80 hover:bg-white/12 hover:text-white"
            >
              {plugin.id.startsWith("solo-scene3d") ? <Download size={10} /> : <Copy size={10} />}
              {exportNotice ?? (plugin.id.startsWith("solo-scene3d") ? "Export .PLY" : "Copy")}
            </button>
          )}

          {hasTool("table-lock") && (
            <button
              type="button"
              onClick={() => setTableLocked((v) => !v)}
              className={`rounded-lg border px-2 py-1 text-[10px] font-medium ${
                tableLocked
                  ? "border-emerald-400/40 bg-emerald-500/18 text-emerald-200"
                  : "border-white/12 bg-white/[0.05] text-white/70 hover:text-white"
              }`}
            >
              {tableLocked ? "Table Locked" : "Auto Table"}
            </button>
          )}

          {tracker.config.sourceKind === "recorded-video" ? (
            <button
              type="button"
              onClick={() => void tracker.start("webcam")}
              title="Close Demo Clip and return to live camera"
              className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1 text-[10px] font-semibold text-[#05080D] transition hover:bg-amber-300"
            >
              <X size={11} />
              Exit Demo
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void tracker.selectRecordedScenario(plugin.recommendedClip)}
              title={`Load built-in synthetic Demo Clip (${plugin.recommendedClip})`}
              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2 py-1 text-[10px] font-medium text-white/80 hover:bg-white/10 hover:text-white"
            >
              <Film size={10} />
              Demo Clip
            </button>
          )}

          <SessionRecordControl
            origin="gym-capture"
            scenarioId={plugin.id}
            scenarioTitle={plugin.title}
            overlayCaptureRefs={overlayCaptureRefs}
            stageCanvasRef={canvasRef}
            onOpenDataset={onOpenDataset}
          />

          <button
            type="button"
            onClick={() => setLocalResetTick((n) => n + 1)}
            title="Reset Arena"
            className="grid h-6 w-6 place-items-center rounded-lg border border-white/12 bg-white/[0.05] text-white/75 hover:bg-white/12 hover:text-white"
          >
            <RotateCcw size={11} />
          </button>
        </div>
      </div>

      {/* Optional contextual model-support banner */}
      {viewBanner}

      {/* Inline Open-Vocab Prompts Bar (shown on objects scenarios; auto-switches to YOLOE-26 on Apply!) */}
      {promptOpen && hasTool("objects-prompt") && (
        <div className="space-y-1.5 border-b border-white/[0.08] bg-[#202020] px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-orange-200/85">Detect labels:</span>
            <input
              type="text"
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  applyObjectPrompts(promptDraft);
                }
              }}
              placeholder="phone, cup, bottle, glasses, pen, watch"
              className="min-w-[200px] flex-1 rounded-md border border-white/12 bg-black/40 px-2.5 py-1 text-[11px] text-white outline-none focus:border-orange-400/50"
            />
            <button
              type="button"
              onClick={() => applyObjectPrompts(promptDraft)}
              className="rounded-md bg-orange-400 px-2.5 py-1 text-[10.5px] font-semibold text-[#05080D] hover:bg-orange-300"
            >
              Apply
            </button>
            <div className="flex flex-wrap items-center gap-1 text-[9.5px]">
              {(
                [
                  { label: "Held Items", text: "phone, cup, water bottle, glasses, keys, pen" },
                  { label: "Desk", text: "person, laptop, phone, mug, notebook, headphones" },
                  { label: "Room", text: "person, chair, lamp, pillow, book, plant" },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setPromptDraft(preset.text);
                    applyObjectPrompts(preset.text);
                  }}
                  className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-white/65 transition hover:border-orange-400/40 hover:text-white"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
            {isOpenVocabModel ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={
                    objectsRouting?.lastError
                      ? "text-rose-300"
                      : promptsSynced
                        ? "text-emerald-300"
                        : "text-sky-300"
                  }
                >
                  {objectsRouting?.lastError
                    ? `Prompt error: ${objectsRouting.lastError}`
                    : promptsSynced
                      ? `● Active on ${objectsModelId === "backend:yoloe-26m" ? "YOLOE-26m" : "YOLOE-26"}${
                          typeof objectsRouting?.appliedParams?.promptEncodeMs === "number"
                            ? ` (${Math.round(objectsRouting.appliedParams.promptEncodeMs)}ms)`
                            : ""
                        }:`
                      : "◌ Encoding prompts on YOLOE-26…"}
                </span>
                {requestedObjPrompts.map((p) => (
                  <span
                    key={p}
                    className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] text-white/85"
                  >
                    {p}
                  </span>
                ))}
                {promptAutoSwitchNotice && (
                  <span className="rounded-md bg-emerald-500/18 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-200">
                    {promptAutoSwitchNotice}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-amber-200/90">
                <span>
                  {objectsModelId === "backend:apriltag-aruco"
                    ? "AprilTag 6DoF detects printed tags only — click Apply to switch to YOLOE-26 Open."
                    : "YOLO26 uses fixed 80 COCO classes — click Apply to switch to YOLOE-26 Open for custom labels."}
                </span>
                {yoloeAvailable && (
                  <button
                    type="button"
                    onClick={() => tracker.switchSessionModel("objects", preferredYoloeId)}
                    className="rounded-md border border-emerald-400/40 bg-emerald-500/18 px-2 py-0.5 font-semibold text-emerald-200 hover:bg-emerald-500/30"
                  >
                    Switch to YOLOE-26 Open
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Inline Visual Grounding Prompt Bar (shown directly on grounding scenarios) */}
      {hasTool("grounding-prompt") && (
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-[#202020] px-3 py-2 text-[11px]">
          <span className="inline-flex items-center gap-1 text-sky-200/90">
            <Search size={11} /> Ground:
          </span>
          <input
            type="text"
            value={groundingDraft}
            onChange={(e) => setGroundingDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && groundingDraft.trim()) {
                void tracker.queryGrounding(groundingDraft.trim());
              }
            }}
            placeholder="point to my phone, coffee cup, lamp…"
            className="min-w-[200px] flex-1 rounded-md border border-white/12 bg-black/40 px-2.5 py-1 text-[11px] text-white outline-none focus:border-sky-400/50"
          />
          <button
            type="button"
            disabled={tracker.groundingLoading || !groundingDraft.trim()}
            onClick={() => void tracker.queryGrounding(groundingDraft.trim())}
            className="rounded-md bg-sky-400 px-2.5 py-1 text-[10.5px] font-semibold text-[#05080D] hover:bg-sky-300 disabled:opacity-50"
          >
            {tracker.groundingLoading ? "Locating…" : "Locate"}
          </button>
          {tracker.frontierError && (
            <span className="w-full text-[10px] text-rose-300">{tracker.frontierError}</span>
          )}
        </div>
      )}

      {!hasTool("grounding-prompt") && tracker.frontierError && (
        <div className="border-b border-rose-400/20 bg-rose-950/40 px-3 py-1.5 text-[10.5px] text-rose-200">
          {tracker.frontierError}
        </div>
      )}

      {/* Inline Depth Z-Slice Range Bar */}
      {hasTool("depth-slice") && (
        <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.08] bg-[#202020] px-3 py-1.5 font-mono text-[10px] text-white/75">
          <span>Z-Slice Band:</span>
          <label className="inline-flex items-center gap-1.5">
            <span className="text-sky-300">Near {Math.round(depthSliceNear * 100)}%</span>
            <input
              type="range"
              min={0.05}
              max={0.9}
              step={0.02}
              value={depthSliceNear}
              onChange={(e) => setDepthSliceNear(Number(e.target.value))}
              className="w-24 accent-sky-400"
            />
          </label>
          <label className="inline-flex items-center gap-1.5">
            <span className="text-emerald-300">Far {Math.round(depthSliceFar * 100)}%</span>
            <input
              type="range"
              min={0.1}
              max={0.98}
              step={0.02}
              value={depthSliceFar}
              onChange={(e) => setDepthSliceFar(Number(e.target.value))}
              className="w-24 accent-emerald-400"
            />
          </label>
        </div>
      )}

      {/* Inline Depth Push-to-Click Sensitivity & Body Plane Calibration Bar */}
      {hasTool("depth-poke") && (
        <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.08] bg-[#202020] px-3 py-1.5 font-mono text-[10px] text-white/75">
          <label className="inline-flex items-center gap-2">
            <span className="text-amber-300">
              Push Travel +{Math.round(depthPokeDelta * 100)}%
            </span>
            <input
              type="range"
              min={0.08}
              max={0.26}
              step={0.01}
              value={depthPokeDelta}
              onChange={(e) => setDepthPokeDelta(Number(e.target.value))}
              className="w-28 accent-amber-400"
            />
            <span className="text-white/45">
              {depthPokeDelta <= 0.11 ? "Light" : depthPokeDelta >= 0.19 ? "Firm" : "Balanced"}
            </span>
          </label>
          <button
            type="button"
            onClick={() => {
              depthPokeRecalSeqRef.current += 1;
            }}
            className="rounded-md border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 transition hover:bg-sky-500/25"
          >
            Recalibrate Body Plane
          </button>
          <span className="text-white/45">
            Hover in pad until sky-blue, then push straight toward camera
          </span>
        </div>
      )}

      {/* Inline YAMNet 521-Class Custom Sound Trigger Picker */}
      {hasTool("yamnet-picker") && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] bg-[#202020] px-3 py-1.5 text-[10px]">
          <span className="font-medium text-lime-200/85">Trigger Sounds:</span>
          {["Whistling", "Finger snapping", "Clapping", "Bell", "Typing", "Guitar", "Laughter"].map(
            (cls) => {
              const cur = tracker.config.calibration.customYamnetClasses ?? [
                "Whistling",
                "Finger snapping",
                "Clapping",
              ];
              const active = cur.includes(cls);
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => {
                    const next = active ? cur.filter((x) => x !== cls) : [...cur, cls];
                    tracker.updateCalibration({ customYamnetClasses: next });
                  }}
                  className={`rounded-md border px-2 py-0.5 font-medium transition ${
                    active
                      ? "border-lime-400/50 bg-lime-500/20 text-lime-100"
                      : "border-white/10 bg-white/[0.03] text-white/55 hover:text-white"
                  }`}
                >
                  {cls}
                </button>
              );
            },
          )}
        </div>
      )}

      {/* HERO INTERACTIVE STAGE */}
      <div
        className={`relative h-[clamp(400px,calc(100svh-275px),600px)] w-full overflow-hidden bg-[#141414] ${
          !footer ? "rounded-b-2xl" : ""
        } ${
          hasTool("point-track-seed") || exemplarMode
            ? "cursor-crosshair"
            : plugin.id === "solo-scene3d" || plugin.id === "solo-scene3d-relief"
              ? "cursor-grab active:cursor-grabbing"
              : ""
        }`}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("button") || target.closest("input")) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width < 10 || rect.height < 10) return;
          const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / rect.width));
          const ny = Math.max(0.01, Math.min(0.99, (e.clientY - rect.top) / rect.height));
          stageClickPtRef.current = { x: nx, y: ny };
          stageClickSeqRef.current += 1;

          if (!tracker.running) return;
          if (exemplarMode) {
            setExemplarMode(false);
            const box: [number, number, number, number] = [
              Math.max(0.02, nx - 0.1),
              Math.max(0.02, ny - 0.1),
              Math.min(0.98, nx + 0.1),
              Math.min(0.98, ny + 0.1),
            ];
            void tracker.setObjectExemplar(box, "visual-exemplar");
            return;
          }
          if (hasTool("point-track-seed")) {
            void tracker.seedPointTrack(nx, ny);
            return;
          }
          if (plugin.id === "solo-grounding-loop") {
            void tracker.reverseGroundAt(nx, ny);
          }
        }}
        onPointerDown={(e) => {
          if (plugin.id !== "solo-scene3d" && plugin.id !== "solo-scene3d-relief") return;
          const target = e.target as HTMLElement;
          if (target.closest("button")) return;
          draggingOrbitRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (
            !draggingOrbitRef.current ||
            (plugin.id !== "solo-scene3d" && plugin.id !== "solo-scene3d-relief")
          )
            return;
          const dx = e.clientX - draggingOrbitRef.current.x;
          const dy = e.clientY - draggingOrbitRef.current.y;
          draggingOrbitRef.current = { x: e.clientX, y: e.clientY };
          orbitYawRef.current = Math.max(-75, Math.min(75, orbitYawRef.current + dx * 0.35));
          orbitPitchRef.current = Math.max(-45, Math.min(45, orbitPitchRef.current + dy * 0.25));
        }}
        onPointerUp={() => {
          draggingOrbitRef.current = null;
        }}
        onPointerLeave={() => {
          draggingOrbitRef.current = null;
        }}
      >
        {isArBackdrop && (
          <div className="absolute inset-0 z-0">
            <SpatialOverlayCanvas
              channel={tracker.channel}
              videoStream={tracker.videoStream}
              mjpegUrl={tracker.mjpegUrl}
              onMjpegError={tracker.refreshBlackmagicStream}
              previewSource={tracker.previewSource}
              layers={arBackdropLayers}
              mirrorX={tracker.config.calibration.mirrorX}
              splitWipeEnabled={tracker.splitWipeEnabled}
              splitWipeX={tracker.splitWipeX}
              onChangeSplitWipeX={tracker.setSplitWipeX}
              captureRefs={overlayCaptureRefs}
              className="h-full w-full"
            />
          </div>
        )}

        {plugin.useAvatar3DStage && !isArBackdrop && (
          <div className="absolute inset-0 z-10">
            <AvatarMirror3DStage
              channel={tracker.channel}
              serviceUrl={tracker.serviceUrl}
              mirrorX={tracker.config.calibration.mirrorX}
              stageCalibration={tracker.config.calibration.stageCalibration ?? null}
              onChangeMirrorX={(next) => tracker.updateCalibration({ mirrorX: next })}
              onSaveCalibration={(cal) => tracker.updateCalibration({ stageCalibration: cal })}
              className="h-full w-full"
            />
          </div>
        )}

        {useGpuStage && gpuStageKind && (
          <div className="absolute inset-0 z-[5]">
            <GpuScenarioStage
              kind={gpuStageKind}
              channel={tracker.channel}
              previewSource={tracker.previewSource}
              mirrorX={tracker.config.calibration.mirrorX}
              wireframe={wireframeEnabled}
              orbitYawRef={orbitYawRef}
              orbitPitchRef={orbitPitchRef}
              onUnavailable={() => setGpuStageAvailable(false)}
              className="h-full w-full"
            />
          </div>
        )}

        {gpuStageKind && gpuStageAvailable && (
          <button
            type="button"
            onClick={() => setGpuStageEnabled((v) => !v)}
            className={`absolute right-3 bottom-2.5 z-20 rounded-full border px-2.5 py-0.5 font-mono text-[9.5px] font-medium backdrop-blur-md transition ${
              gpuStageEnabled
                ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-100"
                : "border-white/15 bg-[#151515]/84 text-white/65 hover:text-white"
            }`}
            title="Switch between WebGL2 GPU shader pass and Canvas2D fallback"
          >
            {gpuStageEnabled ? "GPU: WebGL2" : "GPU: Off (2D)"}
          </button>
        )}

        <canvas
          ref={canvasRef}
          className="pointer-events-none absolute inset-0 z-10 h-full w-full"
        />

        {/* Calm Top-Center Coaching Pill */}
        {tracker.running && plugin.id !== "stack-clumsy-gauntlet" && !plugin.useAvatar3DStage && (
          <div className="pointer-events-none absolute top-3 left-1/2 z-20 max-w-[92%] -translate-x-1/2 rounded-full border border-white/[0.11] bg-[#151515]/84 px-3.5 py-1 text-center text-[10.5px] text-white/80 backdrop-blur-xl">
            {plugin.coachingText}
          </div>
        )}

        {/* Unified Non-Blocking Model Switching / Loading / Fault Overlay (invisible when live) */}
        <ModelTransitionOverlay
          categories={relevantCats}
          position={plugin.useAvatar3DStage && !isArBackdrop ? "top-left" : "top-right"}
        />

        {/* Click-to-Pin Primary Operator Pills + Auto Main-Person Mode */}
        {tracker.running &&
          hasTool("operator-pin") &&
          tracker.summary.subjectsPreview.length > 0 && (
            <div className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-full border border-white/14 bg-[#151515]/90 px-2.5 py-1 backdrop-blur-xl">
              <span className="text-[9.5px] font-semibold text-white/60">Main Person:</span>
              <button
                type="button"
                onClick={() => tracker.setOperatorLockMode("auto-active")}
                className={`rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold transition ${
                  tracker.config.calibration.operatorLockMode === "auto-active"
                    ? "border-sky-400/50 bg-sky-500/20 text-sky-100"
                    : "border-white/12 bg-white/[0.04] text-white/65 hover:text-white"
                }`}
              >
                Auto
              </button>
              {tracker.summary.subjectsPreview.map((sub) => {
                const isPinned =
                  tracker.config.calibration.operatorLockMode === "pinned-subject" &&
                  tracker.config.calibration.pinnedSubjectId === sub.trackId;
                return (
                  <button
                    key={sub.trackId}
                    type="button"
                    onClick={() => tracker.pinSubject(isPinned ? null : sub.trackId)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold transition ${
                      sub.isPrimaryOperator
                        ? "border-emerald-400/55 bg-emerald-500/20 text-emerald-100"
                        : "border-white/12 bg-white/[0.06] text-white/75 hover:bg-white/14"
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: sub.accentColor }}
                    />
                    <span>{sub.displayName || sub.trackId}</span>
                    {isPinned ? <span>🔒</span> : sub.isPrimaryOperator ? <span>★</span> : null}
                  </button>
                );
              })}
            </div>
          )}

        {/* Compact Corner PiP Camera Monitor */}
        {!isArBackdrop && !pipHidden && (
          <div className="absolute right-3 bottom-3 z-20 w-[236px] overflow-hidden rounded-[6px] border border-[#333333] bg-[#1d1d1d]/92 shadow-[0_14px_36px_rgba(0,0,0,0.6)] backdrop-blur-md">
            <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.08] px-2.5 py-1 text-[10px]">
              <span
                title={liveActiveIds.join(" + ") || "No active engines"}
                className="flex min-w-0 items-center gap-1.5 truncate font-mono text-white/80"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    tracker.running &&
                    tracker.config.sourceKind === "blackmagic" &&
                    !tracker.blackmagicLive
                      ? "animate-pulse bg-amber-400"
                      : tracker.running
                        ? "bg-emerald-400"
                        : "bg-white/30"
                  }`}
                />
                <span className="shrink-0">{tracker.summary.fps} FPS</span>
                <span className="truncate text-emerald-200/90">· {pipModelLabel}</span>
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onChangeBackdropMode("ar-camera")}
                  title="Expand camera to full Live AR"
                  className="rounded p-0.5 text-white/60 hover:bg-white/10 hover:text-white"
                >
                  <Maximize2 size={11} />
                </button>
                <button
                  type="button"
                  onClick={() => setPipHidden(true)}
                  title="Hide camera monitor"
                  className="rounded p-0.5 text-white/60 hover:bg-white/10 hover:text-white"
                >
                  <EyeOff size={11} />
                </button>
              </div>
            </div>
            <div className="relative aspect-video w-full bg-black">
              <SpatialOverlayCanvas
                channel={tracker.channel}
                videoStream={tracker.videoStream}
                mjpegUrl={tracker.mjpegUrl}
                onMjpegError={tracker.refreshBlackmagicStream}
                previewSource={tracker.previewSource}
                layers={cleanStageLayers}
                mirrorX={tracker.config.calibration.mirrorX}
                compact
                captureRefs={overlayCaptureRefs}
                className="h-full w-full"
              />
              {showHandComfortBox && (
                <div
                  className="pointer-events-none absolute border border-dashed border-emerald-400/45"
                  style={{
                    left: `${tracker.activeUxProfile.comfortBox.left * 100}%`,
                    top: `${tracker.activeUxProfile.comfortBox.top * 100}%`,
                    width: `${(tracker.activeUxProfile.comfortBox.right - tracker.activeUxProfile.comfortBox.left) * 100}%`,
                    height: `${(tracker.activeUxProfile.comfortBox.bottom - tracker.activeUxProfile.comfortBox.top) * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        )}

        {!isArBackdrop && pipHidden && (
          <button
            type="button"
            onClick={() => setPipHidden(false)}
            className="absolute right-3 bottom-3 z-20 inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#1d1d1d]/92 px-3 py-1.5 text-[11px] font-medium text-white/80 backdrop-blur-xl hover:bg-white/12"
          >
            <Eye size={12} /> Show PiP
          </button>
        )}

        {isArBackdrop && (
          <button
            type="button"
            onClick={() => onChangeBackdropMode("canvas-pip")}
            className="absolute right-3 bottom-3 z-20 inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#1d1d1d]/90 px-3 py-1.5 text-[11px] font-medium text-white/85 backdrop-blur-xl hover:bg-white/12"
          >
            <Minimize2 size={12} /> Canvas + PiP
          </button>
        )}

        {/* Guided Blackmagic SRT Connect / 1-Time QR / Diagnostics Overlay (disappears automatically once live!) */}
        {tracker.running &&
          tracker.config.sourceKind === "blackmagic" &&
          !tracker.blackmagicLive && <BlackmagicConnectCard variant="stage" />}

        {/* Standby Start Overlay */}
        {!tracker.running && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#141414]/84 p-6 text-center backdrop-blur-md">
            <h2 className="text-[16px] font-semibold tracking-tight text-[#e8e8e8]">
              {plugin.title}
            </h2>
            <p className="mt-1 max-w-md text-[12px] text-[#aaaaaa]">{plugin.tagline}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                data-testid="stage-standby-start-btn"
                onClick={() => void tracker.smartStart()}
                className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#ff7a2c] px-4 py-2 text-[12px] font-semibold text-[#1d1d1d] transition hover:opacity-90"
              >
                <Video size={14} /> Start Camera
              </button>
              <button
                type="button"
                data-testid="stage-standby-demo-btn"
                onClick={() => void tracker.selectRecordedScenario(plugin.recommendedClip)}
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#242424] px-4 py-2 text-[12px] font-medium text-[#e8e8e8] transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
              >
                <Film size={13} /> Try Demo Clip
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap justify-center gap-1.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => void tracker.start("webcam")}
                className="inline-flex items-center gap-1 rounded-[4px] border border-[#2c2c2c] bg-[#1d1d1d] px-2.5 py-1 text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
              >
                <Video size={11} /> Webcam
              </button>
              <button
                type="button"
                onClick={() => void tracker.start("native-ane")}
                className="inline-flex items-center gap-1 rounded-[4px] border border-[#2c2c2c] bg-[#1d1d1d] px-2.5 py-1 text-[#aaaaaa] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
              >
                <Play size={11} /> ANE 60fps (:8770)
              </button>
              <button
                type="button"
                onClick={() => void tracker.start("blackmagic")}
                className="inline-flex items-center gap-1 rounded-[4px] border border-[#2c2c2c] bg-[#1d1d1d] px-2.5 py-1 text-[#aaaaaa] transition hover:border-[#555555] hover:text-[#e8e8e8]"
              >
                <Radio size={11} /> Blackmagic :8770
              </button>
            </div>
            {standbyQuickActions && (
              <div className="mt-4 flex max-w-xl flex-wrap items-center justify-center gap-1.5 border-t border-[#2c2c2c] pt-3.5">
                {standbyQuickActions}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Embedded Stage Footer (attached seamlessly inside the unified stage card) */}
      {footer && (
        <div className="rounded-b-[5px] border-t border-[#2c2c2c] bg-[#242424]">{footer}</div>
      )}
    </div>
  );
}
