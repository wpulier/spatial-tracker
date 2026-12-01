"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { CategoryId } from "../protocol";
import { CompareView } from "./CompareView";
import { DefaultsHubView } from "./DefaultsHubView";
import { GymView } from "./GymView";
import { ModelsHardwareModal } from "./ModelsHardwareModal";
import { PoweringView } from "./PoweringView";
import { useSpatialTracker } from "./provider";
import { SandboxView } from "./SandboxView";
import { StudioTopBar, type StudioTabId } from "./StudioTopBar";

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
  "defaults",
  "powering",
]);

function resolveInitialTab(propTab?: StudioTabId): StudioTabId {
  if (propTab && VALID_TABS.has(propTab)) return propTab;
  if (typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search).get("tab") as StudioTabId | null;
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
  const [activeTab, setActiveTab] = useState<StudioTabId>(() => resolveInitialTab(initialTab));
  const [focusedProjectId] = useState<string | undefined>(() =>
    resolveInitialProjectId(initialProjectId),
  );
  const [gymTarget, setGymTarget] = useState<{
    mode: "solo" | "stacks";
    categoryId: CategoryId;
    /** `null` represents the live Custom Sandbox Stack (`stack-custom`) */
    stackId: string | null;
  }>(() => ({
    mode: "solo",
    categoryId: "hands",
    stackId: tracker.activeConsumerStack.id,
  }));
  const [compareTarget, setCompareTarget] = useState<{
    kind: "solo" | "stacked";
    targetId: string;
  }>({ kind: "solo", targetId: "hands" });
  const [hardwareModalOpen, setHardwareModalOpen] = useState(false);

  // Enter non-destructive Solo Gym on mount; restore insulated consumer stack on unmount
  useEffect(() => {
    tracker.enterSoloGym("hands");
    return () => {
      tracker.exitLabSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTabChange = (tab: StudioTabId) => {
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
      tracker.enterSandbox();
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

  return (
    <div className="min-h-screen bg-[#06080E] text-white selection:bg-emerald-400/30 selection:text-white">
      <StudioTopBar
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        onOpenHardwareModal={() => setHardwareModalOpen(true)}
        consumerAction={consumerAction}
      />

      <main className="mx-auto max-w-[1520px] px-4 py-4">
        {activeTab === "gym" && (
          <GymView
            consumerName={consumerName}
            initialMode={gymTarget.mode}
            initialSoloCategoryId={gymTarget.categoryId}
            initialStackId={gymTarget.stackId}
            onGymTargetChange={setGymTarget}
            onJumpToCompare={handleJumpToCompare}
            onOpenHardwareModal={() => setHardwareModalOpen(true)}
          />
        )}

        {activeTab === "sandbox" && (
          <SandboxView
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
          />
        )}

        {activeTab === "compare" && (
          <CompareView
            key={`${compareTarget.kind}:${compareTarget.targetId}`}
            initialKind={compareTarget.kind}
            initialTargetId={compareTarget.targetId}
          />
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
            initialProjectId={focusedProjectId}
            onOpenDefaults={() => handleTabChange("defaults")}
          />
        )}
      </main>

      <ModelsHardwareModal
        open={hardwareModalOpen}
        onClose={() => setHardwareModalOpen(false)}
      />
    </div>
  );
}
