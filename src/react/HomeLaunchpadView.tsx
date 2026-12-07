"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Cpu,
  Layers,
  Play,
  Shuffle,
  Sparkles,
  Video,
} from "lucide-react";
import { isProjectLive } from "../core/projects-store";
import { DEFAULT_LAYERS, type CategoryId, type SpatialLayerVisibility } from "../protocol";
import { DiscoverCardFigure } from "./DiscoverCardFigure";
import {
  CURATED_HOME_CARD_IDS,
  DISCOVER_GROUPS,
  findDiscoverCardById,
  resolveDiscoverCardReadiness,
  type DiscoverCardSpec,
  type DiscoverWorkflowId,
} from "./GymDiscoverGallery";
import { useSpatialTracker } from "./provider";
import { SpatialOverlayCanvas } from "./SpatialOverlayCanvas";

export interface HomeCustomModelSummary {
  id: string;
  name: string;
  kind: string;
  projectId: string;
  featureProfile?: string;
}

export interface HomeLaunchpadViewProps {
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  onOpenGym: (opts?: { discover?: boolean }) => void;
  onOpenTrain: () => void;
  onOpenSandbox: () => void;
  onLaunchToySolo: (
    categoryId: CategoryId,
    scenarioId: string,
    preferredModelId?: string | null,
  ) => void;
  onLaunchToyStack: (stackId: string) => void;
  onLaunchWorkflow: (workflow: DiscoverWorkflowId) => void;
  onTestCustomModel: (
    projectId: string,
    modelId: string,
    kind: string,
    featureProfile?: string,
  ) => void;
  onOpenProjectSandbox: (projectId: string) => void;
}

const HERO_LIVE_LAYERS: SpatialLayerVisibility = {
  ...DEFAULT_LAYERS,
  camera: true,
  hands: true,
  face: true,
  pose: true,
  reticle: true,
  objects: true,
};

function shortModelKind(kind: string): string {
  if (kind === "custom-temporal") return "Gesture";
  if (kind === "custom-fewshot") return "Object";
  if (kind === "custom-detector") return "Detector";
  return "Custom";
}

/**
 * Clean, welcoming Home Launchpad for Spatial Tracker Studio.
 * Zero 20-item sidebar on arrival — live 16:9 interactive preview, 3 clear starting paths,
 * 8 curated animated "Try Right Now" cards (reusing DiscoverCardFigure), Surprise Me,
 * and a quiet "Your Studio" custom-models & recent-projects strip.
 *
 * Studio-only component (fenced in `src/boundary.test.ts`).
 */
export function HomeLaunchpadView({
  activeProjectId = null,
  activeProjectName = null,
  onOpenGym,
  onOpenTrain,
  onOpenSandbox,
  onLaunchToySolo,
  onLaunchToyStack,
  onLaunchWorkflow,
  onTestCustomModel,
  onOpenProjectSandbox,
}: HomeLaunchpadViewProps) {
  const tracker = useSpatialTracker();
  const [customModels, setCustomModels] = useState<HomeCustomModelSummary[]>([]);
  const [liveChipText, setLiveChipText] = useState<string>("hands · ready");

  const curatedCards = useMemo<DiscoverCardSpec[]>(() => {
    const picked: DiscoverCardSpec[] = [];
    for (const id of CURATED_HOME_CARD_IDS) {
      const card = findDiscoverCardById(id);
      if (card) picked.push(card);
    }
    return picked;
  }, []);

  const [previewCardId, setPreviewCardId] = useState<string>(
    () => curatedCards[0]?.id ?? "discover-flow-particles",
  );
  const previewCard = useMemo(
    () => curatedCards.find((c) => c.id === previewCardId) ?? curatedCards[0] ?? null,
    [curatedCards, previewCardId],
  );

  // Throttled (~8Hz) live gesture/pinch readout when camera or demo is running
  useEffect(() => {
    if (!tracker.running) return;
    let lastPaint = 0;
    return tracker.channel.subscribe((frame) => {
      const now = performance.now();
      if (now - lastPaint < 120) return;
      lastPaint = now;
      const pinch = frame.controls?.pinchStrength ?? 0;
      const gest = frame.controls?.gesture;
      const topObj = frame.objects?.[0];
      if (gest && gest !== "idle") {
        setLiveChipText(
          pinch > 0.15 ? `${gest} · ${pinch.toFixed(2)}` : gest,
        );
      } else if (topObj) {
        setLiveChipText(`${topObj.label} · ${topObj.score.toFixed(2)}`);
      } else if (pinch > 0.15) {
        setLiveChipText(`pinch · ${pinch.toFixed(2)}`);
      } else if (frame.hands && frame.hands.length > 0) {
        setLiveChipText(`${frame.hands.length} hand${frame.hands.length > 1 ? "s" : ""} tracked`);
      } else {
        setLiveChipText(`${tracker.summary.fps || 0} fps · live`);
      }
    });
  }, [tracker.running, tracker.channel, tracker.summary.fps]);

  // Lazily fetch user's trained custom models when Hub :8770 is online
  useEffect(() => {
    if (!tracker.serviceConnected) {
      setCustomModels([]);
      return;
    }
    let alive = true;
    const ac = new AbortController();
    const base = tracker.serviceUrl.replace(/\/+$/, "");
    const qs = activeProjectId ? `?projectId=${encodeURIComponent(activeProjectId)}` : "";
    void fetch(`${base}/api/trainer/models${qs}`, { cache: "no-store", signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { ok?: boolean; models?: HomeCustomModelSummary[] } | null) => {
        if (!alive) return;
        setCustomModels(Array.isArray(body?.models) ? body.models.slice(0, 4) : []);
      })
      .catch(() => {
        if (alive) setCustomModels([]);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [tracker.serviceConnected, tracker.serviceUrl, activeProjectId]);

  const liveModelCount = useMemo(
    () => tracker.engines.filter((e) => e.available).length,
    [tracker.engines],
  );

  const allDiscoverCards = useMemo(
    () => DISCOVER_GROUPS.flatMap((g) => g.cards),
    [],
  );

  const resolveCard = (card: DiscoverCardSpec) =>
    resolveDiscoverCardReadiness(card, {
      engines: tracker.engines,
      categoryDefaults: tracker.defaults.categoryDefaults,
      stacks: tracker.defaults.stacks,
      serviceConnected: tracker.serviceConnected,
    });

  const launchCard = (card: DiscoverCardSpec) => {
    const status = resolveCard(card);
    if (card.target.kind === "solo") {
      onLaunchToySolo(card.target.categoryId, card.target.scenarioId, status.preferredModelId);
    } else if (card.target.kind === "stack") {
      onLaunchToyStack(card.target.stackId);
    } else {
      onLaunchWorkflow(card.target.workflow);
    }
  };

  const handleSurpriseMe = () => {
    const readyPool = allDiscoverCards.filter((c) => resolveCard(c).ready);
    const pool = readyPool.length > 0 ? readyPool : allDiscoverCards;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) launchCard(pick);
  };

  return (
    <div
      data-testid="home-launchpad-view"
      className="mx-auto flex w-full max-w-[1360px] flex-col gap-8 px-2 pt-4 pb-8 sm:px-4"
    >
      {/* 1. TOP HERO BAND */}
      <section
        aria-label="Welcome to Spatial Tracker Studio"
        className="grid grid-cols-1 items-center gap-7 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,1.18fr)] lg:gap-10"
      >
        <div className="flex max-w-[540px] flex-col gap-4">
          <h1 className="text-[28px] leading-[1.16] font-bold tracking-[-0.025em] text-[#e8e8e8] sm:text-[36px]">
            Play with your camera, teach it something new.
          </h1>
          <p className="text-[13.5px] leading-[21px] text-[#bbbbbb]">
            Track hands, objects, depth, GPU shaders, and gaze locally on Apple Silicon—then turn gestures into live interactions in seconds.
          </p>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {tracker.running ? (
              <button
                type="button"
                data-testid="home-open-stage-btn"
                onClick={() => (previewCard ? launchCard(previewCard) : onOpenGym())}
                className="inline-flex h-[38px] items-center gap-2 rounded-[4px] bg-[#ff7a2c] px-4 text-[12px] font-semibold text-[#1d1d1d] transition hover:opacity-90 active:translate-y-[1px]"
              >
                <Sparkles size={13} />
                Open Live Stage
                <ArrowRight size={13} />
              </button>
            ) : (
              <button
                type="button"
                data-testid="home-start-camera-btn"
                onClick={() => void tracker.smartStart()}
                className="inline-flex h-[38px] items-center gap-2 rounded-[4px] bg-[#ff7a2c] px-4 text-[12px] font-semibold text-[#1d1d1d] transition hover:opacity-90 active:translate-y-[1px]"
              >
                <Video size={13} />
                Start Camera
              </button>
            )}

            <button
              type="button"
              data-testid="home-try-demo-btn"
              onClick={() => void tracker.selectRecordedScenario("viewport-navigation")}
              className="inline-flex h-[38px] items-center gap-2 rounded-[4px] border border-[#333333] bg-[#242424] px-4 text-[12px] font-medium text-[#e8e8e8] transition hover:border-[#555555] hover:bg-[#272727] active:translate-y-[1px]"
            >
              <Play size={12} />
              Try Demo Clip
            </button>
          </div>

          <div
            data-testid="home-hw-status-pill"
            className="mt-1 inline-flex items-center gap-2 self-start rounded-[4px] border border-[#2b2b2b] bg-[#1d1d1d] px-2.5 py-1.5 font-mono text-[10px] text-[#aaaaaa]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                tracker.serviceConnected ? "bg-[#32b877]" : "bg-[#6b6b6b]"
              }`}
            />
            {tracker.serviceConnected ? (
              <span>
                <strong className="font-medium text-[#e8e8e8]">Apple ANE :8770</strong> ready ·{" "}
                {liveModelCount} live models
              </span>
            ) : (
              <span>
                <strong className="font-medium text-[#e8e8e8]">Browser WebGPU</strong> ready ·{" "}
                {liveModelCount} live model{liveModelCount === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>

        {/* 16:9 Interactive Hero Preview (Live Camera OR Animated DiscoverCardFigure Hover Preview) */}
        <div
          aria-label="Interactive camera stage preview"
          className="relative aspect-video w-full overflow-hidden rounded-[6px] border border-[#333333] bg-[#161616] transition hover:border-[#555555]"
        >
          {tracker.running ? (
            <SpatialOverlayCanvas
              channel={tracker.channel}
              videoStream={tracker.videoStream}
              mjpegUrl={tracker.mjpegUrl}
              onMjpegError={tracker.refreshBlackmagicStream}
              previewSource={tracker.previewSource}
              layers={HERO_LIVE_LAYERS}
              mirrorX={tracker.config.calibration.mirrorX}
              className="h-full w-full"
            />
          ) : previewCard ? (
            <div className="h-full w-full [&>div]:h-full [&>div]:rounded-none [&>div]:border-0">
              <DiscoverCardFigure cardId={previewCard.id} />
            </div>
          ) : null}

          {/* Top-left preview status badge */}
          <div className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#151515]/88 px-2.5 py-1 font-mono text-[10px] text-[#e8e8e8] backdrop-blur-sm">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                tracker.running ? "bg-[#32b877]" : "bg-[#ff7a2c]"
              }`}
            />
            <span>
              {tracker.running
                ? `Live Camera · ${tracker.summary.fps || 0} FPS`
                : `Preview · ${previewCard?.title ?? "Hands"}`}
            </span>
          </div>

          {/* Bottom-left live signal / gesture hint chip */}
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-[4px] border border-[#ff7a2c]/70 bg-[#151515]/88 px-2 py-0.5 font-mono text-[10px] text-[#e8e8e8] backdrop-blur-sm">
            {tracker.running ? liveChipText : (previewCard?.gestureHint ?? "Pinch · drag")}
          </div>

          {/* Bottom-right Jump into Stage affordance */}
          <button
            type="button"
            data-testid="home-jump-stage-btn"
            onClick={() => (previewCard ? launchCard(previewCard) : onOpenGym())}
            className="absolute right-3 bottom-3 inline-flex h-[30px] items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#1d1d1d]/92 px-3 text-[11px] font-medium text-[#e8e8e8] backdrop-blur-sm transition hover:border-[#ff7a2c] hover:bg-[#23201e] hover:text-[#ff7a2c]"
          >
            Jump into Stage
            <ArrowRight size={11} />
          </button>
        </div>
      </section>

      {/* 2. START HERE — 3 BIG SCANNABLE ACTION CARDS */}
      <section aria-label="Start here" className="flex flex-col gap-3.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[15px] font-bold tracking-tight text-[#e8e8e8]">Start here</h2>
          <span className="font-mono text-[10px] text-[#888888]">3 ways to create</span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          <button
            type="button"
            data-testid="home-start-gym"
            onClick={() => onOpenGym()}
            className="group flex flex-col justify-between gap-4 rounded-[6px] border border-[#2b2b2b] bg-[#242424] p-5 text-left transition hover:-translate-y-[1px] hover:border-[#ff7a2c] hover:bg-[#23201e]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-[4px] border border-[#333333] bg-[#202020] text-[#ff7a2c] transition group-hover:border-[#ff7a2c] group-hover:bg-[#ff7a2c]/15">
                <Play size={15} />
              </span>
              <span className="font-mono text-[10px] text-[#888888] transition group-hover:text-[#ff7a2c]">
                Opens Gym →
              </span>
            </div>
            <div className="space-y-1">
              <h3 className="text-[15.5px] font-semibold text-[#e8e8e8]">Play Experiments</h3>
              <p className="text-[12px] leading-[18px] text-[#bbbbbb]">
                Test hands, WebGL2 GPU shaders, depth, gaze &amp; AR toys in one click.
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="home-start-train"
            onClick={onOpenTrain}
            className="group flex flex-col justify-between gap-4 rounded-[6px] border border-[#2b2b2b] bg-[#242424] p-5 text-left transition hover:-translate-y-[1px] hover:border-[#ff7a2c] hover:bg-[#23201e]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-[4px] border border-[#333333] bg-[#202020] text-[#ff7a2c] transition group-hover:border-[#ff7a2c] group-hover:bg-[#ff7a2c]/15">
                <Cpu size={15} />
              </span>
              <span className="font-mono text-[10px] text-[#888888] transition group-hover:text-[#ff7a2c]">
                Opens Train →
              </span>
            </div>
            <div className="space-y-1">
              <h3 className="text-[15.5px] font-semibold text-[#e8e8e8]">Teach &amp; Train AI</h3>
              <p className="text-[12px] leading-[18px] text-[#bbbbbb]">
                Hold up an object or record a gesture to train your own model locally on Apple Silicon.
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="home-start-sandbox"
            onClick={onOpenSandbox}
            className="group flex flex-col justify-between gap-4 rounded-[6px] border border-[#2b2b2b] bg-[#242424] p-5 text-left transition hover:-translate-y-[1px] hover:border-[#ff7a2c] hover:bg-[#23201e]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-[4px] border border-[#333333] bg-[#202020] text-[#ff7a2c] transition group-hover:border-[#ff7a2c] group-hover:bg-[#ff7a2c]/15">
                <Layers size={15} />
              </span>
              <span className="font-mono text-[10px] text-[#888888] transition group-hover:text-[#ff7a2c]">
                Opens Sandbox →
              </span>
            </div>
            <div className="space-y-1">
              <h3 className="text-[15.5px] font-semibold text-[#e8e8e8]">Build a Stack</h3>
              <p className="text-[12px] leading-[18px] text-[#bbbbbb]">
                Mix models, drop spatial zones &amp; GPU gates, watch 60Hz Scope, and stream OSC.
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* 3. CURATED "TRY RIGHT NOW" 2×4 GRID (REUSING DiscoverCardFigure) */}
      <section aria-label="Try Right Now" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[15px] font-bold tracking-tight text-[#e8e8e8]">Try Right Now</h2>
            <span className="font-mono text-[10px] text-[#888888]">
              {curatedCards.length} instant camera toys · zero setup
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="home-surprise-btn"
              onClick={handleSurpriseMe}
              className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-[#ff7a2c]/55 bg-[#23201e] px-2.5 text-[11px] font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
            >
              <Shuffle size={11} />
              Surprise Me
            </button>
            <button
              type="button"
              data-testid="home-browse-all-btn"
              onClick={() => onOpenGym({ discover: true })}
              className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2.5 text-[11px] font-medium text-[#dddddd] transition hover:border-[#555555] hover:text-[#e8e8e8]"
            >
              Browse all {allDiscoverCards.length} ideas
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {curatedCards.map((card) => {
            const status = resolveCard(card);
            const isStack = card.target.kind === "stack";
            const isPreviewed = previewCard?.id === card.id;
            return (
              <button
                key={card.id}
                type="button"
                data-testid={`home-toy-${card.id}`}
                onMouseEnter={() => setPreviewCardId(card.id)}
                onFocus={() => setPreviewCardId(card.id)}
                onClick={() => launchCard(card)}
                className={`group flex flex-col justify-between gap-2.5 rounded-[6px] border p-2.5 text-left transition hover:-translate-y-[1px] hover:border-[#ff7a2c] hover:bg-[#23201e] ${
                  isPreviewed
                    ? "border-[#ff7a2c]/55 bg-[#23201e]/75"
                    : "border-[#2b2b2b] bg-[#242424]"
                }`}
              >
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
                    className={`pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-[3px] border border-[#2c2c2c] bg-[#1a1a1a]/90 px-1.5 py-0.5 font-mono text-[9px] backdrop-blur-sm ${
                      status.ready ? "text-[#7ce2ad]" : "text-amber-200/85"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        status.ready ? "bg-[#32b877]" : "bg-amber-400"
                      }`}
                    />
                    {status.ready ? "Ready" : "Hub"}
                  </span>
                </div>

                <div className="space-y-1 px-0.5">
                  <h3 className="truncate text-[13px] font-semibold text-[#e8e8e8]">
                    {card.title}
                  </h3>
                  <p className="line-clamp-2 text-[11px] leading-[16px] text-[#aaaaaa]">
                    {card.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[#2c2c2c] px-0.5 pt-2">
                  <span className="truncate font-mono text-[10px] text-[#bbbbbb]">
                    {card.gestureHint}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[#888888] transition group-hover:translate-x-[2px] group-hover:text-[#ff7a2c]">
                    →
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. QUIET SLIM BOTTOM STRIP ("YOUR STUDIO") */}
      <section
        aria-label="Your Studio"
        data-testid="home-your-studio-strip"
        className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[#2b2b2b] bg-[#242424] px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#888888]">
            Your Studio
          </span>
          <span aria-hidden="true" className="hidden h-4 w-px bg-[#333333] sm:inline-block" />

          {customModels.length > 0 ? (
            customModels.map((m) => (
              <button
                key={m.id}
                type="button"
                data-testid={`home-custom-model-${m.id}`}
                onClick={() => onTestCustomModel(m.projectId, m.id, m.kind, m.featureProfile)}
                className="inline-flex h-7 items-center gap-2 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 font-mono text-[10px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[#32b877]" />
                <span className="max-w-[140px] truncate">{m.name}</span>
                <span className="text-[#888888]">· {shortModelKind(m.kind)}</span>
                <span className="text-[#ff7a2c]">Test Live →</span>
              </button>
            ))
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#888888]">
              <span>No custom models yet — teach your first desk object in 10 seconds.</span>
              <button
                type="button"
                data-testid="home-empty-teach-btn"
                onClick={() => onLaunchWorkflow("teach-object")}
                className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 font-mono text-[10px] text-[#ff7a2c] transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
              >
                Teach an Object →
              </button>
            </div>
          )}
        </div>

        {tracker.projects.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#888888]">
              Recent
            </span>
            {tracker.projects.slice(0, 3).map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => onOpenProjectSandbox(proj.id)}
                className="inline-flex h-7 items-center gap-1.5 rounded-[4px] border border-[#333333] bg-[#202020] px-2.5 font-mono text-[10px] text-[#dddddd] transition hover:border-[#ff7a2c] hover:bg-[#23201e]"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isProjectLive(proj) ? "bg-[#32b877]" : "bg-[#ff7a2c]"
                  }`}
                />
                <span className="max-w-[120px] truncate">{proj.name}</span>
                <span className="text-[#888888]">· Sandbox</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 5. QUIET STATUS FOOTER */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2c2c2c] pt-3 font-mono text-[10px] text-[#777777]">
        <div className="flex items-center gap-2">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              tracker.running ? "bg-[#32b877]" : "bg-[#6b6b6b]"
            }`}
          />
          <span>
            {tracker.running ? "Live" : "Ready"} · Home · {activeProjectName ?? "Global Studio"}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span>{tracker.serviceConnected ? "Apple ANE (:8770)" : "Browser WebGPU"}</span>
          <span>
            {liveModelCount} live model{liveModelCount === 1 ? "" : "s"}
          </span>
        </div>
      </footer>
    </div>
  );
}
