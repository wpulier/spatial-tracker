"use client";

import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import type { CategoryId } from "../protocol";
import { setGymRecordTarget } from "../core/gym-study";
import type { StageBackdropMode } from "../core/plugin-types";
import { CompareView } from "./CompareView";
import { DefaultsHubView } from "./DefaultsHubView";
import { ForkToProjectModal, type ForkToProjectSeed } from "./ForkToProjectModal";
import type { DiscoverWorkflowId } from "./GymDiscoverGallery";
import { GymView } from "./GymView";
import type { GymWorkbenchTab } from "./GymWorkbenchDock";
import { parseGymDeepLink } from "./gym-deep-link";
import { ModelsHardwareModal } from "./ModelsHardwareModal";
import { PoweringView } from "./PoweringView";
import { ProjectContextBar } from "./ProjectContextBar";
import { useSpatialTracker, useSpatialTrackerActions } from "./provider";
import { SandboxView, type SandboxLaunchIntent } from "./SandboxView";
import { StudioTopBar, type StudioTabId } from "./StudioTopBar";
import { fetchDatasetCatalog } from "./datasets/dataset-api";
import { GymSimLiveRunner, readGymSimLiveRequest } from "./datasets/GymSimLiveRunner";
import { readStudyLink } from "./datasets/studies-api";

const LazyDatasetsView = lazy(() =>
  import("./datasets/DatasetsView").then((m) => ({ default: m.DatasetsView })),
);

export interface SpatialTrackerStudioProps {
  /** Human-readable name of the host app consuming Spatial Tracker defaults (defaults to "Active App") */
  consumerName?: string;
  /** Optional host-provided top-right action button (e.g. a link back to the host app) */
  consumerAction?: ReactNode;
  /** Optional initial tab (also auto-reads `?tab=` query param on client) */
  initialTab?: StudioTabId;
  /** Optional initial project ID to focus in the Powering tab (also auto-reads `?project=`) */
  initialProjectId?: string;
}

const VALID_TABS: ReadonlySet<StudioTabId> = new Set([
  "gym",
  "sandbox",
  "compare",
  "datasets",
  "defaults",
  "powering",
]);

function resolveInitialTab(propTab?: StudioTabId): StudioTabId {
  if (propTab && VALID_TABS.has(propTab)) return propTab;
  if (typeof window !== "undefined") {
    const raw = new URLSearchParams(window.location.search).get("tab");
    // "studies" is the Studies tab's name (its id is still "datasets").
    const q = (raw === "studies" ? "datasets" : raw) as StudioTabId | null;
    if (q && VALID_TABS.has(q)) return q;
  }
  return "gym";
}

function resolveInitialProjectId(propProjectId?: string): string | undefined {
  if (propProjectId) return propProjectId;
  if (typeof window !== "undefined") {
    return new URLSearchParams(window.location.search).get("project") ?? undefined;
  }
  return undefined;
}

/**
 * Slim, minimalist Spatial Tracker Studio:
 * - Single 52px top bar (`Gym · Sandbox · Compare · Defaults · Powering`)
 * - Enters non-destructive ephemeral Lab session on mount and restores the insulated
 *   consumer/project config on unmount (leaving Studio never leaks Lab experiments!)
 * - 100% domain-agnostic (zero hardcoded consumer routes inside `@spatial-tracker/sdk`).
 */
export function SpatialTrackerStudio({
  consumerName = "Active App",
  consumerAction,
  initialTab,
  initialProjectId,
}: SpatialTrackerStudioProps) {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();
  const [initialGymLink] = useState(() =>
    typeof window !== "undefined" ? parseGymDeepLink(window.location.search, tracker.defaults.stacks) : null,
  );
  const [activeTab, setActiveTab] = useState<StudioTabId>(() => resolveInitialTab(initialTab));
  const [focusedProjectId, setFocusedProjectId] = useState<string | null>(() => {
    const init = resolveInitialProjectId(initialProjectId);
    return init ? init.trim().toLowerCase() : null;
  });
  const [gymTarget, setGymTarget] = useState<{
    mode: "solo" | "stacks";
    categoryId: CategoryId;
    /** `null` represents the live Custom Sandbox Stack (`stack-custom`) */
    stackId: string | null;
  }>(() => ({
    mode: initialGymLink?.mode ?? "solo",
    categoryId: initialGymLink?.categoryId ?? "hands",
    stackId:
      initialGymLink?.mode === "stacks"
        ? (initialGymLink.stackId ?? null)
        : tracker.activeConsumerStack.id,
  }));
  const [compareTarget, setCompareTarget] = useState<{
    kind: "solo" | "stacked";
    targetId: string;
  }>({ kind: "solo", targetId: "hands" });
  const [focusedDatasetId, setFocusedDatasetId] = useState<string | null>(null);
  const [untaggedDatasetsCount, setUntaggedDatasetsCount] = useState(0);
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);
  const [forkModalSeed, setForkModalSeed] = useState<ForkToProjectSeed | null>(null);
  const [forkModalOpen, setForkModalOpen] = useState(false);
  const [sandboxLaunchIntent, setSandboxLaunchIntent] = useState<SandboxLaunchIntent | null>(null);
  const openForkModal = (seed?: ForkToProjectSeed) => {
    setForkModalSeed(seed ?? null);
    setForkModalOpen(true);
  };
  // ?simDataset=<clip>: play a Gym study clip through the Gym as if live and store it as a run.
  const [simRequest] = useState(() => (typeof window !== "undefined" ? readGymSimLiveRequest(window.location.search) : null));
  const [gymMount, setGymMount] = useState<{
    key: number;
    scenarioId: string | null;
    discoverOpen: boolean;
    backdrop: StageBackdropMode | null;
    workbenchTab: GymWorkbenchTab | null;
  }>(() => ({
    key: 0,
    scenarioId: initialGymLink?.scenarioId ?? null,
    discoverOpen: Boolean(initialGymLink?.discover),
    backdrop: initialGymLink?.backdrop ?? null,
    workbenchTab: initialGymLink?.workbench ?? null,
  }));
  const handleSimEnterGym = useCallback(
    (t: { mode: "solo"; categoryId: string; scenarioId?: string } | { mode: "stack"; stackId: string; scenarioId?: string }) => {
      if (t.mode === "solo") {
        setGymTarget((prev) => ({ ...prev, mode: "solo", categoryId: t.categoryId as CategoryId }));
        tracker.enterSoloGym(t.categoryId as CategoryId);
      } else {
        setGymTarget((prev) => ({ ...prev, mode: "stacks", stackId: t.stackId }));
        tracker.enterStackGym(t.stackId);
      }
      setActiveTab("gym");
      setGymMount((m) => ({
        key: m.key + 1,
        scenarioId: t.scenarioId || null,
        discoverOpen: false,
        backdrop: null,
        workbenchTab: null,
      }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ?study=<project>/<surface>/<study>&request=<id> (the study page's "Open Studio"): open exactly the test it
  // wants recorded: the Gym on the study's scenario or stack, the camera on. Rec Test picks up the request.
  const [studyLink] = useState(() => (typeof window !== "undefined" ? readStudyLink(window.location.search) : null));
  // Synchronously pre-bind the Gym's "Record into" study target when both a Gym deep link and ?study= are present.
  const [studyTargetPrebound] = useState(() => {
    if (!studyLink || !initialGymLink) return false;
    const studyShortId = studyLink.study.split("/")[2];
    if (!studyShortId) return false;
    if (initialGymLink.mode === "stacks" && initialGymLink.stackId) {
      setGymRecordTarget(`stack:${initialGymLink.stackId}`, studyShortId);
      return true;
    }
    if (initialGymLink.mode === "solo" && initialGymLink.scenarioId) {
      setGymRecordTarget(`solo:${initialGymLink.scenarioId}`, studyShortId);
      return true;
    }
    return false;
  });
  void studyTargetPrebound;
  useEffect(() => {
    if (!studyLink || simRequest) return;
    let alive = true;
    const studyShortId = studyLink.study.split("/")[2] || null;
    void fetch(`${tracker.serviceUrl.replace(/\/+$/, "")}/api/studies/${studyLink.study}/record.json`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((rec: { study?: { defaultsTarget?: { kind?: string; stackId?: string; categoryId?: string; scenarioId?: string } } } | null) => {
        if (!alive) return;
        const t = rec?.study?.defaultsTarget;
        if (t?.kind === "gym-stack" && t.stackId) {
          if (studyShortId) setGymRecordTarget(`stack:${t.stackId}`, studyShortId);
          handleSimEnterGym({ mode: "stack", stackId: t.stackId, scenarioId: t.scenarioId || undefined });
        } else if (t?.kind === "gym-solo" && t.categoryId) {
          if (studyShortId && t.scenarioId) setGymRecordTarget(`solo:${t.scenarioId}`, studyShortId);
          handleSimEnterGym({ mode: "solo", categoryId: t.categoryId, scenarioId: t.scenarioId || undefined });
        }
        // Recording needs a live camera: a demo or recorded clip as the source switches to the webcam.
        const live = !["recorded-video", "synthetic"].includes(String(tracker.config.sourceKind));
        void (live ? Promise.resolve() : actions.setSourceKind("webcam")).then(() => {
          if (!tracker.running || !live) void tracker.smartStart();
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, [studyLink]);

  // Late-resolve custom user-created stack deep links once defaults sync from the Hub
  const [lateStackApplied, setLateStackApplied] = useState(false);
  useEffect(() => {
    if (lateStackApplied || initialGymLink || simRequest || typeof window === "undefined") return;
    const resolved = parseGymDeepLink(window.location.search, tracker.defaults.stacks);
    if (!resolved) return;
    setLateStackApplied(true);
    if (resolved.mode === "stacks") {
      if (resolved.stackId === null) {
        setGymTarget((prev) => ({ ...prev, mode: "stacks", stackId: null }));
        tracker.handoffSandboxToGym();
      } else if (resolved.stackId) {
        setGymTarget((prev) => ({ ...prev, mode: "stacks", stackId: resolved.stackId! }));
        tracker.enterStackGym(resolved.stackId);
      }
      setActiveTab("gym");
      setGymMount((m) => ({
        key: m.key + 1,
        scenarioId: resolved.scenarioId ?? null,
        discoverOpen: Boolean(resolved.discover),
        backdrop: resolved.backdrop ?? null,
        workbenchTab: resolved.workbench ?? null,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker.defaults.stacks, lateStackApplied, initialGymLink, simRequest]);

  // Probe untagged dataset count lazily on mount when Hub is live
  useEffect(() => {
    if (!tracker.serviceConnected) return;
    let alive = true;
    void fetchDatasetCatalog(tracker.serviceUrl)
      .then((cat) => {
        if (alive) setUntaggedDatasetsCount(cat.counts.untagged ?? 0);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [tracker.serviceConnected, tracker.serviceUrl]);

  // Enter non-destructive Gym session on mount (honoring any direct Gym deep link); restore consumer stack on unmount
  useEffect(() => {
    if (initialGymLink?.mode === "stacks") {
      if (initialGymLink.stackId === null) {
        tracker.handoffSandboxToGym();
      } else if (initialGymLink.stackId) {
        tracker.enterStackGym(initialGymLink.stackId);
      } else {
        tracker.enterSoloGym("hands");
      }
    } else {
      const catId = initialGymLink?.categoryId ?? "hands";
      tracker.enterSoloGym(catId);
      if (initialGymLink?.modelId) {
        actions.switchSessionModel(catId, initialGymLink.modelId);
      }
    }
    return () => {
      tracker.exitLabSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTabChange = (tab: StudioTabId) => {
    setSandboxLaunchIntent(null);
    setActiveTab(tab);
    if (tab === "gym") {
      if (gymTarget.mode === "solo") {
        tracker.enterSoloGym(gymTarget.categoryId);
      } else if (gymTarget.stackId === null) {
        tracker.handoffSandboxToGym();
      } else {
        tracker.enterStackGym(gymTarget.stackId);
      }
    } else if (tab === "sandbox") {
      if (focusedProjectId) {
        tracker.enterProjectSandbox(focusedProjectId);
      } else {
        tracker.enterSandbox();
      }
    } else if (tab === "compare") {
      tracker.selectDynamicCompareSuite(compareTarget.kind, compareTarget.targetId);
    } else if (tab === "powering") {
      void tracker.refreshProjects();
    }
  };

  const handleJumpToCompare = (kind: "solo" | "stacked", targetId: string) => {
    setCompareTarget({ kind, targetId });
    setActiveTab("compare");
    tracker.selectDynamicCompareSuite(kind, targetId);
  };

  const handleTestSoloInGym = (categoryId: CategoryId) => {
    setGymTarget((prev) => ({ ...prev, mode: "solo", categoryId }));
    tracker.enterSoloGym(categoryId);
    setActiveTab("gym");
  };

  const handleTestStackInGym = (stackId: string | null) => {
    setGymTarget((prev) => ({ ...prev, mode: "stacks", stackId }));
    if (stackId === null) {
      tracker.handoffSandboxToGym();
    } else {
      tracker.enterStackGym(stackId);
    }
    setActiveTab("gym");
  };

  const handleOpenStackInSandbox = (stackId: string) => {
    tracker.enterSandbox(stackId);
    setActiveTab("sandbox");
  };

  const handleTestCustomModelInSandbox = (projectId: string, modelId?: string, kind?: string) => {
    if (projectId && projectId !== "studio") {
      setFocusedProjectId(projectId);
      tracker.enterProjectSandbox(projectId);
    } else {
      tracker.enterSandbox();
    }
    if (modelId) {
      if (kind === "custom-detector" || kind === "custom-fewshot") {
        tracker.toggleSessionCategory("objects", true);
        tracker.switchSessionModel("objects", modelId);
      } else if (kind === "custom-temporal") {
        tracker.updateSessionModelParams(modelId, { enabled: true });
      }
    }
    setActiveTab("sandbox");
  };

  const handleOpenTeachInSandbox = (projectId?: string) => {
    if (projectId && projectId !== "studio" && projectId !== "tracker") {
      setFocusedProjectId(projectId);
      tracker.enterProjectSandbox(projectId);
    } else if (focusedProjectId) {
      tracker.enterProjectSandbox(focusedProjectId);
    } else {
      tracker.enterSandbox();
    }
    tracker.toggleSessionCategory("objects", true);
    const preferredYoloe =
      tracker.engines.find((e) => e.id === "backend:yoloe-26" && e.available)?.id ??
      tracker.engines.find((e) => e.id === "backend:yoloe-26m" && e.available)?.id ??
      null;
    if (preferredYoloe) {
      tracker.switchSessionModel("objects", preferredYoloe);
    }
    setSandboxLaunchIntent((prev) => ({ kind: "teach-object", seq: (prev?.seq ?? 0) + 1 }));
    setActiveTab("sandbox");
  };

  const handleLaunchDiscoverWorkflow = (workflow: DiscoverWorkflowId) => {
    if (workflow === "train-model") {
      setFocusedDatasetId(null);
      setActiveTab("datasets");
      return;
    }
    if (workflow === "teach-object") {
      handleOpenTeachInSandbox(focusedProjectId ?? undefined);
      return;
    }
    if (workflow === "scope-osc") {
      setActiveTab("gym");
      return;
    }
    if (focusedProjectId) {
      tracker.enterProjectSandbox(focusedProjectId);
    } else {
      tracker.enterSandbox();
    }
    setSandboxLaunchIntent((prev) => ({ kind: "spatial-recipe", seq: (prev?.seq ?? 0) + 1 }));
    setActiveTab("sandbox");
  };

  const handleOpenDataset = (datasetId: string) => {
    setFocusedDatasetId(datasetId);
    setActiveTab("datasets");
  };

  const handleLoadDatasetInGym = (videoUrl: string, title: string) => {
    tracker.enterSoloGym("hands");
    setGymTarget((prev) => ({ ...prev, mode: "solo", categoryId: "hands" }));
    setActiveTab("gym");
    void tracker.loadVideoUrl(videoUrl, title, { loop: true, playbackRate: 1, autoPlay: true });
  };

  const handleSelectProjectContext = (projectId: string | null) => {
    const cleanId = projectId ? projectId.trim().toLowerCase() : null;
    setFocusedProjectId(cleanId);
    if (typeof window !== "undefined") {
      try {
        const url = new URL(window.location.href);
        if (cleanId) url.searchParams.set("project", cleanId);
        else url.searchParams.delete("project");
        window.history.replaceState(null, "", url.toString());
      } catch {
        // ignore URL update failures in restricted environments
      }
    }
    if (cleanId) {
      if (activeTab === "sandbox" || activeTab === "defaults") {
        setActiveTab("sandbox");
        tracker.enterProjectSandbox(cleanId);
      }
    }
  };

  const activeContextProject = focusedProjectId
    ? (tracker.projects.find((p) => p.id === focusedProjectId) ?? null)
    : null;

  const handleLoadDatasetInSandbox = (videoUrl: string, title: string) => {
    tracker.enterSandbox();
    setActiveTab("sandbox");
    void tracker.loadVideoUrl(videoUrl, title, { loop: true, playbackRate: 1, autoPlay: true });
  };

  return (
    <div className="min-h-screen bg-[#202020] text-[#dddddd] selection:bg-[#ff7a2c]/30 selection:text-[#e8e8e8]">
      <StudioTopBar
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        onOpenHardwareModal={() => setHardwareModalOpen(true)}
        untaggedDatasetsCount={untaggedDatasetsCount}
        consumerAction={consumerAction}
        activeProjectContextId={focusedProjectId}
        onSelectProjectContext={handleSelectProjectContext}
      />

      <main className="mx-auto max-w-[1680px] px-3 py-3">
        {activeContextProject && (
          <ProjectContextBar
            project={activeContextProject}
            onEnsureStageTab={() => {
              if (activeTab !== "sandbox" && activeTab !== "gym") {
                setActiveTab("sandbox");
              }
            }}
            onExitContext={() => handleSelectProjectContext(null)}
          />
        )}
        {activeTab === "gym" && (
          <GymView
            key={gymMount.key}
            initialScenarioId={gymMount.scenarioId}
            initialDiscoverOpen={gymMount.discoverOpen}
            initialBackdrop={gymMount.backdrop}
            initialWorkbenchTab={gymMount.workbenchTab}
            syncUrl={!simRequest}
            consumerName={consumerName}
            initialMode={gymTarget.mode}
            initialSoloCategoryId={gymTarget.categoryId}
            initialStackId={gymTarget.stackId}
            onGymTargetChange={setGymTarget}
            onJumpToCompare={handleJumpToCompare}
            onOpenHardwareModal={() => setHardwareModalOpen(true)}
            onOpenDataset={handleOpenDataset}
            onForkToProject={openForkModal}
            onLaunchDiscoverWorkflow={handleLaunchDiscoverWorkflow}
          />
        )}

        {activeTab === "sandbox" && (
          <SandboxView
            activeProjectId={activeContextProject?.id ?? null}
            activeProjectName={activeContextProject?.name ?? null}
            launchIntent={sandboxLaunchIntent}
            onTestStackInGym={() => {
              setGymTarget((prev) => ({
                ...prev,
                mode: "stacks",
                stackId: null,
              }));
              setActiveTab("gym");
            }}
            onCompareStack={() => handleJumpToCompare("stacked", "__sandbox__")}
            onOpenHardwareModal={() => setHardwareModalOpen(true)}
            onOpenDataset={handleOpenDataset}
            onForkToProject={openForkModal}
            onOpenTrainingStudio={() => {
              setFocusedDatasetId(null);
              setActiveTab("datasets");
            }}
          />
        )}

        {activeTab === "compare" && (
          <CompareView
            key={`${compareTarget.kind}:${compareTarget.targetId}`}
            initialKind={compareTarget.kind}
            initialTargetId={compareTarget.targetId}
          />
        )}

        {activeTab === "datasets" && (
          <Suspense
            fallback={
              <div className="grid min-h-[320px] place-items-center rounded-[6px] border border-[#333333] bg-[#242424] text-xs text-[#888888]">
                Loading Ground-Truth Datasets Workbench…
              </div>
            }
          >
            <LazyDatasetsView
              initialDatasetId={focusedDatasetId}
              onLoadIntoGym={handleLoadDatasetInGym}
              onLoadIntoSandbox={handleLoadDatasetInSandbox}
              onTestCustomModelInSandbox={handleTestCustomModelInSandbox}
              onOpenTeachInSandbox={handleOpenTeachInSandbox}
              onUntaggedCountChange={setUntaggedDatasetsCount}
            />
          </Suspense>
        )}

        {activeTab === "defaults" && (
          <DefaultsHubView
            onTestSoloInGym={handleTestSoloInGym}
            onTestStackInGym={(stackId) => handleTestStackInGym(stackId)}
            onOpenStackInSandbox={handleOpenStackInSandbox}
            onCompareSolo={(catId) => handleJumpToCompare("solo", catId)}
            onCompareStack={(stackId) => handleJumpToCompare("stacked", stackId)}
            onOpenPowering={() => handleTabChange("powering")}
          />
        )}

        {activeTab === "powering" && (
          <PoweringView
            initialProjectId={focusedProjectId ?? undefined}
            onOpenDefaults={() => handleTabChange("defaults")}
            onForkToProject={openForkModal}
          />
        )}
      </main>
      {simRequest && <GymSimLiveRunner request={simRequest} onEnterGym={handleSimEnterGym} />}

      <ForkToProjectModal
        open={forkModalOpen}
        seed={forkModalSeed}
        onClose={() => setForkModalOpen(false)}
        onOpenProjectContext={(pid) => {
          const cleanId = pid.trim().toLowerCase();
          handleSelectProjectContext(cleanId);
          setActiveTab("sandbox");
          tracker.enterProjectSandbox(cleanId);
        }}
      />

      <ModelsHardwareModal
        open={hardwareModalOpen}
        onClose={() => setHardwareModalOpen(false)}
      />
    </div>
  );
}
