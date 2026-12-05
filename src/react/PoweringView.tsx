"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  FolderPlus,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  getProjectEffectiveCategories,
  isProjectLive,
  resolveModelForProject,
} from "../core/projects-store";
import {
  getCategory,
  getModelDisplayName,
  getModelsForCategory,
  getPrimitivesForAction,
  resolveActionBindingsTable,
} from "../core/registry";
import type { CategoryId, ExperienceActionId, GesturePrimitiveId } from "../protocol";
import { useLiveGestureState } from "./ActiveGesturePill";
import type { ForkToProjectSeed } from "./ForkToProjectModal";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export interface PoweringViewProps {
  /** Optional initial project ID to focus (e.g., from `?tab=powering&project=<id>`) */
  initialProjectId?: string;
  /** Optional jump callback to Tracker Global Defaults tab */
  onOpenDefaults?: () => void;
  onForkToProject?: (seed?: ForkToProjectSeed) => void;
}

const CONNECT_SNIPPET = `import { SpatialTrackerProvider, type SpatialProjectManifest } from "@spatial-tracker/sdk/provider";
import { TrackerServiceBadge } from "@spatial-tracker/sdk/overlay";

const PROJECT: SpatialProjectManifest = {
  id: "my-project",
  name: "My Project",
  description: "Powered by Spatial Tracker",
  categories: ["hands"],
  actions: [],
};

// Wrap your app root:
// <SpatialTrackerProvider project={PROJECT}>
//   <TrackerServiceBadge theme="light" minimal />
// </SpatialTrackerProvider>

// QA from day one (spatial-tracker docs/QA_STUDIES.md › Adding QA to a new project):
// 1. A Record control: useSessionRecorder from "@spatial-tracker/sdk/capture" with
//    { projectId: "my-project", surface: "main", study: "<study id>" } in its metadata
//    (template: docs/templates/qa/RecordToStudy.example.tsx)
// 2. qa/main.studies.json (your questions) + "qa:studies": "node ../spatial-tracker/scripts/qa-studies.mjs --file qa/main.studies.json"
// 3. qa/main.goal.json (checks, tunables, replay settings) pointing at your defaults file
// Studies then appear here, under this project.`;

function AppleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-colors duration-200 ${
        checked ? "bg-emerald-500" : "bg-white/15"
      }`}
    >
      <span
        className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

/**
 * Calm, macOS System Settings–style `Powering` workspace:
 * - Clean project sidebar + grouped settings cards
 * - Zero engineering footers, raw slugs, or dev prefixes
 * - Per-project model overrides (inheriting Tracker Defaults) & Apple-switch gestures
 */
export function PoweringView({ initialProjectId, onOpenDefaults, onForkToProject }: PoweringViewProps) {
  const tracker = useSpatialTracker();
  const liveGesture = useLiveGestureState();
  const [selectedId, setSelectedId] = useState<string | null>(
    () =>
      initialProjectId?.trim().toLowerCase() ??
      tracker.activeProject?.id ??
      tracker.projects[0]?.id ??
      null,
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const selectedProject =
    tracker.projects.find((p) => p.id === selectedId) ??
    tracker.activeProject ??
    tracker.projects[0] ??
    null;

  const effectiveCategories = selectedProject
    ? getProjectEffectiveCategories(selectedProject)
    : [];

  const actionRows =
    selectedProject && selectedProject.actions.length > 0
      ? resolveActionBindingsTable({
          actionBindings: selectedProject.actionBindings,
          resolveModel: (categoryId) => {
            const r = resolveModelForProject(tracker.defaults, selectedProject, categoryId);
            return {
              modelId: r.modelId,
              source: r.source === "project-override" ? "stack-override" : "category-default",
            };
          },
          catalog: tracker.engines,
        }).filter((row) => selectedProject.actions.includes(row.action.id))
      : [];

  const steeringPresets = tracker.defaults.stacks.filter(
    (s) => s.group === "steering" || s.id === "hands-free-gaze",
  );

  return (
    <div className="mx-auto max-w-[1040px] py-3">
      {tracker.projects.length === 0 ? (
        <div className="mx-auto max-w-lg rounded-[24px] border border-white/[0.08] bg-white/[0.025] px-8 py-14 text-center">
          <h2 className="text-[19px] font-semibold tracking-tight text-white">
            No Projects Connected
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-white/55">
            Apps powered by Spatial Tracker appear here automatically so you can tailor each
            project&rsquo;s tracking models and gestures in one place.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {onForkToProject && (
              <button
                type="button"
                data-testid="powering-empty-new-project-btn"
                onClick={() =>
                  onForkToProject({ suggestedName: "New Spatial App", blueprintId: "tabletop-zones" })
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-4 py-2 text-[12.5px] font-semibold text-[#05080D] transition hover:bg-emerald-300"
              >
                <FolderPlus size={14} />
                New Project
              </button>
            )}
            <button
              type="button"
              onClick={() => setConnectModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[12.5px] font-semibold text-[#07090F] transition hover:bg-white/90"
            >
              <Plus size={14} />
              Connect a Project
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[248px_minmax(0,1fr)]">
          {/* Left macOS Settings Sidebar */}
          <aside className="space-y-2">
            <div className="flex items-center justify-between px-2.5 pb-1">
              <h2 className="text-[12px] font-semibold tracking-wide text-white/45">
                Projects
              </h2>
              <div className="flex items-center gap-1">
                {onForkToProject && (
                  <button
                    type="button"
                    data-testid="powering-new-project-btn"
                    title="Fork a new standalone project repo"
                    onClick={() => onForkToProject({ suggestedName: "New Spatial App", blueprintId: "tabletop-zones" })}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-100 transition hover:bg-emerald-500/22"
                  >
                    <FolderPlus size={11} />
                    New
                  </button>
                )}
                <button
                  type="button"
                  title="Connect an existing project"
                  onClick={() => setConnectModalOpen(true)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-white/45 transition hover:bg-white/[0.08] hover:text-white"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>

            <div className="space-y-1">
              {tracker.projects.map((proj) => {
                const live = isProjectLive(proj);
                const active = selectedProject?.id === proj.id;
                const effCats = getProjectEffectiveCategories(proj);
                const enabledGestures = proj.actions.filter(
                  (a) => proj.actionBindings?.[a]?.enabled,
                ).length;
                const subtitle =
                  proj.actions.length > 0
                    ? `${effCats.map((c) => getCategory(c)?.shortName ?? c).join(", ")} · ${enabledGestures} gestures`
                    : effCats.map((c) => getCategory(c)?.shortName ?? c).join(", ");

                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(proj.id);
                      setMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition ${
                      active
                        ? "bg-white/[0.09] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "text-white/75 hover:bg-white/[0.04] hover:text-white"
                    }`}
                  >
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        live
                          ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]"
                          : "bg-white/20"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium tracking-[-0.01em]">
                        {proj.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-white/45">
                        {subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Calm Project Sheet */}
          {selectedProject && (
            <section className="space-y-6">
              {/* Hero Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 px-1">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[22px] font-semibold tracking-[-0.02em] text-white">
                      {selectedProject.name}
                    </h3>
                    {isProjectLive(selectedProject) && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        Active
                      </span>
                    )}
                  </div>
                  {selectedProject.description && (
                    <p className="mt-1 text-[13px] text-white/55">
                      {selectedProject.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {selectedProject.url && (
                    <a
                      href={selectedProject.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3.5 text-[12px] font-semibold text-[#07090F] transition hover:bg-white/90"
                    >
                      <span>Open</span>
                      <ArrowUpRight size={13} />
                    </a>
                  )}

                  <div ref={menuRef} className="relative">
                    <button
                      type="button"
                      aria-label="Project options"
                      onClick={() => setMenuOpen((v) => !v)}
                      className="grid h-8 w-8 place-items-center rounded-full border border-white/[0.1] bg-white/[0.04] text-white/70 transition hover:bg-white/[0.1] hover:text-white"
                    >
                      <MoreHorizontal size={15} />
                    </button>

                    {menuOpen && (
                      <div className="absolute top-10 right-0 z-30 w-48 rounded-2xl border border-white/[0.12] bg-[#111521]/96 p-1.5 shadow-2xl backdrop-blur-2xl">
                        <button
                          type="button"
                          onClick={() => {
                            tracker.resetProjectDefaults(selectedProject.id);
                            setMenuOpen(false);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] text-white/85 transition hover:bg-white/[0.08]"
                        >
                          <RotateCcw size={12} className="text-white/55" />
                          Reset to Defaults
                        </button>
                        {tracker.activeProject?.id !== selectedProject.id && (
                          <button
                            type="button"
                            onClick={() => {
                              tracker.removeProject(selectedProject.id);
                              setMenuOpen(false);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] text-rose-300 transition hover:bg-rose-500/15"
                          >
                            <Trash2 size={12} />
                            Remove Project
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Grouped Card 1: Tracking Models */}
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[12px] font-medium text-white/50">Models</span>
                  {onOpenDefaults && (
                    <button
                      type="button"
                      onClick={onOpenDefaults}
                      className="text-[11.5px] font-medium text-white/45 transition hover:text-white/80"
                    >
                      Edit Tracker Defaults
                    </button>
                  )}
                </div>

                <div className="divide-y divide-white/[0.06] overflow-hidden rounded-[20px] border border-white/[0.08] bg-white/[0.025]">
                  {effectiveCategories.map((catId: CategoryId) => {
                    const resolved = resolveModelForProject(
                      tracker.defaults,
                      selectedProject,
                      catId,
                    );
                    const catName = getCategory(catId)?.name ?? catId;
                    const isPinned = resolved.source === "project-override";
                    const trackerDefaultId =
                      tracker.defaults.categoryDefaults[catId] ??
                      getCategory(catId)?.defaultModelId ??
                      "";
                    const options = getModelsForCategory(catId, tracker.engines);

                    return (
                      <div
                        key={catId}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                      >
                        <div>
                          <div className="text-[13.5px] font-medium text-white">{catName}</div>
                          <div className="mt-0.5 text-[11.5px] text-white/45">
                            {isPinned
                              ? `Custom for ${selectedProject.name}`
                              : "Using Tracker Default"}
                          </div>
                        </div>

                        <select
                          aria-label={`${selectedProject.name} ${catName} model`}
                          value={isPinned ? resolved.modelId : "__inherit__"}
                          onChange={(e) =>
                            tracker.setProjectModelOverride(
                              selectedProject.id,
                              catId,
                              e.target.value === "__inherit__" ? null : e.target.value,
                            )
                          }
                          className="cursor-pointer rounded-xl border border-white/[0.1] bg-white/[0.05] px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition hover:bg-white/[0.09] focus:border-white/25"
                        >
                          <option value="__inherit__" className="bg-[#0F131F] text-white">
                            Tracker Default · {getModelDisplayName(trackerDefaultId, tracker.engines)}
                          </option>
                          {options.map((opt) => (
                            <option
                              key={opt.id}
                              value={opt.id}
                              className="bg-[#0F131F] text-white"
                            >
                              {getHumanEngineNameById(opt.id, tracker.engines)}
                              {!opt.available ? " (Offline)" : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Grouped Card 2: Gestures (Rendered ONLY for gesture-enabled projects) */}
              {selectedProject.actions.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                    <div>
                      <div className="text-[12px] font-medium text-white/55">Gestures</div>
                      <div className="text-[11px] text-white/38">
                        Start from a preset or customize any row below
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 text-[11.5px] text-white/50">
                      <span>Preset</span>
                      <select
                        aria-label={`${selectedProject.name} gesture preset`}
                        value={
                          selectedProject.activeStackId &&
                          steeringPresets.some((p) => p.id === selectedProject.activeStackId)
                            ? selectedProject.activeStackId
                            : "__custom__"
                        }
                        onChange={(e) => {
                          if (e.target.value !== "__custom__") {
                            tracker.setProjectPresetStack(selectedProject.id, e.target.value);
                          }
                        }}
                        className="cursor-pointer rounded-xl border border-white/[0.1] bg-white/[0.05] px-3 py-1.5 text-[12px] font-medium text-white outline-none transition hover:bg-white/[0.09] focus:border-white/25"
                      >
                        <option value="__custom__" className="bg-[#0F131F] text-white/75">
                          Custom
                        </option>
                        {steeringPresets.map((preset) => (
                          <option
                            key={preset.id}
                            value={preset.id}
                            className="bg-[#0F131F] text-white"
                          >
                            {preset.name.split("(")[0].trim()}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="divide-y divide-white/[0.06] overflow-hidden rounded-[20px] border border-white/[0.08] bg-white/[0.025]">
                    {actionRows.map((row) => {
                      const primitives = getPrimitivesForAction(row.action.id);
                      const isFiring =
                        tracker.running &&
                        liveGesture.active &&
                        liveGesture.channel === row.action.id;
                      const backingText = row.backingModels
                        .map((bm) => getModelDisplayName(bm.modelId, tracker.engines))
                        .join(" · ");

                      return (
                        <div
                          key={row.action.id}
                          className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors ${
                            isFiring ? "bg-emerald-500/[0.08]" : ""
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[13.5px] font-medium text-white">
                              {row.action.label}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-white/45">
                              {row.conflictWarning || row.capabilityWarning || backingText}
                            </div>
                          </div>

                          <div className="flex items-center gap-3">
                            <select
                              aria-label={`${selectedProject.name} ${row.action.label} gesture`}
                              value={row.primitive?.id ?? ""}
                              disabled={!row.enabled}
                              onChange={(e) =>
                                tracker.setProjectGestureBinding(
                                  selectedProject.id,
                                  row.action.id as ExperienceActionId,
                                  e.target.value as GesturePrimitiveId,
                                )
                              }
                              className="cursor-pointer rounded-xl border border-white/[0.1] bg-white/[0.05] px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition hover:bg-white/[0.09] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {primitives.map((p) => (
                                <option key={p.id} value={p.id} className="bg-[#0F131F] text-white">
                                  {p.label}
                                </option>
                              ))}
                            </select>

                            <AppleSwitch
                              checked={row.enabled}
                              label={`Toggle ${row.action.label}`}
                              onChange={(next) =>
                                tracker.setProjectGestureEnabled(
                                  selectedProject.id,
                                  row.action.id as ExperienceActionId,
                                  next,
                                )
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            </section>
          )}
        </div>
      )}

      {/* Clean Connect-a-Project Sheet (Hidden until requested via `+`) */}
      {connectModalOpen && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-md"
          onClick={() => setConnectModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-[24px] border border-white/[0.12] bg-[#0E121D] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[16px] font-semibold text-white">Connect a Project</h3>
                <p className="mt-1 text-[12.5px] text-white/55">
                  Wrap any React or Vite app with a project manifest—it registers here automatically.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setConnectModalOpen(false)}
                className="grid h-7 w-7 place-items-center rounded-full text-white/50 hover:bg-white/10 hover:text-white"
              >
                <X size={14} />
              </button>
            </div>

            <div className="relative mt-4">
              <pre className="overflow-x-auto rounded-2xl border border-white/[0.08] bg-black/45 p-4 font-mono text-[11.5px] leading-relaxed text-emerald-100/90">
                {CONNECT_SNIPPET}
              </pre>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(CONNECT_SNIPPET);
                  setCopiedSnippet(true);
                  window.setTimeout(() => setCopiedSnippet(false), 1600);
                }}
                className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#121725] px-2.5 py-1 text-[11px] font-medium text-white/85 hover:bg-white/15"
              >
                {copiedSnippet ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                {copiedSnippet ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
