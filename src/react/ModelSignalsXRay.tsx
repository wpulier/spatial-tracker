"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  RefreshCw,
  Shield,
  Sparkles,
  Zap,
} from "lucide-react";
import {
  findNativeModelsForDimension,
  getCategory,
  getCategoryDimensions,
  getModelDimensionSupport,
  readFrameSignalPath,
} from "../core/registry";
import {
  ARKIT_52_BLENDSHAPE_GROUPS,
  type BackendAuditReport,
  type CategoryId,
  type CategoryRoutingStatus,
  type SpatialFrame,
} from "../protocol";
import { getHumanEngineNameById } from "./human-labels";
import { useSpatialTracker } from "./provider";

export interface ModelSignalsXRayProps {
  /** Categories to inspect (defaults to currently enabled router categories) */
  categories?: readonly CategoryId[];
  /** Optional callback to open a dimension's dedicated Gym lens */
  onOpenLens?: (categoryId: CategoryId, scenarioId: string) => void;
  /** Compact mode (e.g. inside Sandbox drawer) */
  compact?: boolean;
  /** Hide outer card wrapper when embedded inside GymWorkbenchDock */
  embedded?: boolean;
}

const DEMAND_SIGNAL_LABELS: Record<string, string> = {
  faceMesh478: "478-pt Face Mesh",
  rvmForegroundRgb: "Halo-Free RGB Cutout",
  yoloeMasks: "Pixel Object Masks",
  flowPhysics: "Optical Loom & Spin",
  trajectories: "Throw Trajectories",
  homography: "Camera Ego-Motion",
  sceneTags: "1000-Class Scene Tags",
  rectangles: "Desk / Wall Planes",
  contoursSvg: "Vector Contours",
  lumaHistogram: "32-Bin Luma Histogram",
  objectnessSaliency: "Object Saliency Map",
  jointRotations: "3D Joint Quaternions",
};

function humanizeBlendshape(key: string): string {
  return key
    .replace(/Left$/, " L")
    .replace(/Right$/, " R")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

function formatSignalValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") {
    return Number.isInteger(val) ? String(val) : val.toFixed(2);
  }
  if (typeof val === "string") {
    if (val.length > 36) return `${val.slice(0, 28)}… (${val.length}ch)`;
    return val;
  }
  if (Array.isArray(val)) return `[${val.length}]`;
  if (typeof val === "object") return `{${Object.keys(val as Record<string, unknown>).length} keys}`;
  return String(val);
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function MeterBar({
  label,
  value,
  display,
  color = "#34d399",
  ticks,
}: {
  label: string;
  value: number;
  display: string;
  color?: string;
  ticks?: number[];
}) {
  const pct = Math.round(clamp01(value) * 100);
  return (
    <div className="flex items-center gap-2 text-[10px]">
      <span className="w-[96px] shrink-0 truncate text-white/70">{label}</span>
      <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className="h-full rounded-full transition-[width] duration-75"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
        {ticks?.map((t) => (
          <div
            key={t}
            className="absolute top-0 bottom-0 w-px bg-white/30"
            style={{ left: `${Math.round(t * 100)}%` }}
          />
        ))}
      </div>
      <span className="w-11 shrink-0 text-right font-mono text-[9.5px] text-white/85">
        {display}
      </span>
    </div>
  );
}

function BipolarMeter({
  label,
  value,
  maxAbs,
  unit = "°",
  color = "#38bdf8",
}: {
  label: string;
  value: number;
  maxAbs: number;
  unit?: string;
  color?: string;
}) {
  const norm = Math.max(-1, Math.min(1, value / Math.max(0.001, maxAbs)));
  const leftPct = norm >= 0 ? 50 : 50 + norm * 50;
  const widthPct = Math.abs(norm) * 50;
  return (
    <div className="flex items-center gap-2 text-[10px]">
      <span className="w-10 shrink-0 text-white/60">{label}</span>
      <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
        <div className="absolute top-0 bottom-0 left-1/2 w-px bg-white/25" />
        <div
          className="absolute top-0 bottom-0 rounded-full transition-all duration-75"
          style={{ left: `${leftPct}%`, width: `${Math.max(1.5, widthPct)}%`, backgroundColor: color }}
        />
      </div>
      <span className="w-12 shrink-0 text-right font-mono text-[9.5px] text-white/85">
        {value >= 0 ? "+" : ""}
        {value.toFixed(1)}
        {unit}
      </span>
    </div>
  );
}

function StatTile({
  label,
  value,
  accent = "text-white",
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 py-1.5">
      <div className="text-[8.5px] font-medium tracking-wider text-white/42 uppercase">{label}</div>
      <div className={`mt-0.5 truncate font-mono text-[11px] font-semibold ${accent}`}>{value}</div>
    </div>
  );
}

function FaceLiveInstrument({ frame }: { frame: SpatialFrame }) {
  const [showAll52, setShowAll52] = useState(false);
  const face = frame.face;
  const facesCount = frame.faces?.length ?? (face ? 1 : 0);

  const blendEntries = useMemo(() => {
    const bs = face?.blendshapes;
    if (!bs) return [];
    const allow = face?.supportedBlendshapes ? new Set(face.supportedBlendshapes) : null;
    const groupColorMap = new Map<string, string>();
    for (const grp of ARKIT_52_BLENDSHAPE_GROUPS) {
      for (const k of grp.keys) groupColorMap.set(k, grp.accent);
    }
    return Object.entries(bs)
      .filter(([k, v]) => typeof v === "number" && (!allow || allow.has(k)))
      .map(([k, v]) => ({
        key: k,
        label: humanizeBlendshape(k),
        value: clamp01(v),
        color: groupColorMap.get(k) ?? "#34d399",
      }))
      .sort((a, b) => b.value - a.value);
  }, [face]);

  if (!face) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-3 text-center text-[10.5px] text-white/50">
        Look toward the camera to watch live gaze, head angle &amp; 52 expressions fire.
      </div>
    );
  }

  const gaze = face.gaze;
  const gazeX = clamp01(gaze?.screenNorm?.x ?? 0.5);
  const gazeY = clamp01(gaze?.screenNorm?.y ?? 0.5);
  const hasBio =
    face.age != null || face.gender != null || face.captureQuality != null || face.reIdSimilarity != null;

  return (
    <div className="space-y-2.5">
      {/* Top Hero: Eye Gaze Mini-Radar + Head Attitude */}
      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
        {/* Live 2D Eye Gaze Radar */}
        <div className="flex flex-col items-center justify-between">
          <div className="relative h-[58px] w-[84px] overflow-hidden rounded-lg border border-sky-400/25 bg-[#04070D]">
            <div className="absolute inset-x-0 top-1/2 h-px bg-white/10" />
            <div className="absolute inset-y-0 left-1/2 w-px bg-white/10" />
            <div
              className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-400/25 ring-1 ring-sky-300 transition-all duration-75"
              style={{ left: `${gazeX * 100}%`, top: `${gazeY * 100}%` }}
            >
              <span className="absolute inset-[3px] rounded-full bg-sky-300" />
            </div>
          </div>
          <span className="mt-1 font-mono text-[9px] text-sky-200/85">
            {gaze ? `Gaze ${Math.round(clamp01(gaze.confidence) * 100)}%` : "Head Aim"}
          </span>
        </div>

        {/* Live Yaw / Pitch / Roll Meters */}
        <div className="flex flex-col justify-center gap-1.5">
          <BipolarMeter label="Yaw" value={face.yawDeg} maxAbs={45} color="#38bdf8" />
          <BipolarMeter label="Pitch" value={face.pitchDeg} maxAbs={35} color="#a78bfa" />
          <BipolarMeter label="Roll" value={face.rollDeg} maxAbs={35} color="#34d399" />
        </div>
      </div>

      {/* Key Metric Tiles */}
      <div className="grid grid-cols-3 gap-1.5">
        <StatTile
          label="Distance"
          value={face.metricDistanceCm != null ? `${face.metricDistanceCm.toFixed(0)} cm` : "—"}
          accent="text-emerald-300"
        />
        <StatTile
          label="Mouth Shape"
          value={face.viseme ? `Viseme ${face.viseme}` : "Rest"}
          accent="text-sky-200"
        />
        <StatTile
          label="Faces"
          value={`${facesCount} tracked`}
          accent="text-white"
        />
      </div>

      {/* Optional Bio / Re-ID strip ONLY when active model emits them */}
      {hasBio && (
        <div className="grid grid-cols-3 gap-1.5">
          {face.age != null && (
            <StatTile label="Est. Age" value={`${Math.round(face.age)}y`} accent="text-amber-200" />
          )}
          {face.gender && (
            <StatTile label="Gender" value={face.gender} accent="text-white" />
          )}
          {face.captureQuality != null && (
            <StatTile
              label="Capture Q"
              value={`${Math.round(clamp01(face.captureQuality) * 100)}%`}
              accent="text-emerald-300"
            />
          )}
          {face.reIdSimilarity != null && (
            <StatTile
              label="Re-ID Match"
              value={`${Math.round(clamp01(face.reIdSimilarity) * 100)}%`}
              accent="text-sky-300"
            />
          )}
        </div>
      )}

      {/* Live 52 ARKit Facial Expressions */}
      {blendEntries.length > 0 && (
        <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span className="text-[10.5px] font-semibold text-white">
                {showAll52 ? `All ${blendEntries.length} Expressions` : "Live Active Expressions"}
              </span>
              {face.expressionVelocity != null && face.expressionVelocity > 0.4 && (
                <span className="rounded bg-emerald-400/15 px-1 py-0.5 font-mono text-[8.5px] text-emerald-200">
                  moving
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowAll52((v) => !v)}
              className="rounded-md border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[9.5px] font-medium text-white/75 transition hover:border-white/25 hover:text-white"
            >
              {showAll52 ? "Top 8" : `All ${blendEntries.length}`}
            </button>
          </div>

          {!showAll52 ? (
            <div className="space-y-1.5">
              {blendEntries.slice(0, 8).map((item) => (
                <MeterBar
                  key={item.key}
                  label={item.label}
                  value={item.value}
                  display={`${Math.round(item.value * 100)}%`}
                  color={item.color}
                />
              ))}
            </div>
          ) : (
            <div className="max-h-[280px] space-y-2.5 overflow-y-auto pr-1">
              {ARKIT_52_BLENDSHAPE_GROUPS.map((grp) => {
                const bs = face.blendshapes ?? {};
                const rows = grp.keys.filter((k) => typeof bs[k] === "number");
                if (rows.length === 0) return null;
                return (
                  <div key={grp.id} className="space-y-1">
                    <div
                      className="text-[9px] font-semibold tracking-wider uppercase"
                      style={{ color: grp.accent }}
                    >
                      {grp.label}
                    </div>
                    {rows.map((k) => {
                      const val = clamp01(bs[k] ?? 0);
                      return (
                        <MeterBar
                          key={k}
                          label={humanizeBlendshape(k)}
                          value={val}
                          display={`${Math.round(val * 100)}%`}
                          color={grp.accent}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HandsLiveInstrument({ frame }: { frame: SpatialFrame }) {
  const diag = frame.controls.diagnostics;
  const anat = diag?.primaryHandAnatomy ?? null;
  const hand = frame.hands[0] ?? null;

  if (!hand && !anat) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-3 text-center text-[10.5px] text-white/50">
        Raise a hand in front of the camera to watch finger curls, pinch ratio &amp; gesture state live.
      </div>
    );
  }

  const curls = anat?.fingerCurls ?? hand?.fingerCurls ?? null;
  const pinchRatio = anat?.pinchRatio ?? hand?.pinchRatio ?? null;
  const palmFacing = anat?.palmFacing ?? hand?.palmFacing ?? null;
  const zt = frame.controls.zoomTelemetry;

  return (
    <div className="space-y-2.5">
      {/* Gesture FSM Banner */}
      <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#070A12] px-2.5 py-2">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              frame.controls.gesture !== "idle" ? "bg-emerald-400" : "bg-white/30"
            }`}
          />
          <span className="text-[11px] font-semibold text-white">
            {frame.controls.gesture === "idle"
              ? "Hand Resting"
              : frame.controls.gesture.replace(/-/g, " ").toUpperCase()}
          </span>
        </div>
        <span className="font-mono text-[9.5px] text-white/60">
          {frame.hands.length} {frame.hands.length === 1 ? "hand" : "hands"} · {anat?.sourceRig ?? "21pt"}
        </span>
      </div>

      {/* Live 5-Finger Curl Meters */}
      {curls && (
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <div className="flex items-center justify-between text-[9.5px]">
            <span className="font-semibold text-white/85">Finger Curls</span>
            <span className="text-white/45">Green = straight · Blue = curled</span>
          </div>
          {(["thumb", "index", "middle", "ring", "pinky"] as const).map((finger) => {
            const val = curls[finger] ?? 0;
            const col = val < 0.38 ? "#34d399" : val > 0.62 ? "#38bdf8" : "#fbbf24";
            return (
              <MeterBar
                key={finger}
                label={finger.charAt(0).toUpperCase() + finger.slice(1)}
                value={val}
                display={val.toFixed(2)}
                color={col}
                ticks={[0.38, 0.62]}
              />
            );
          })}
        </div>
      )}

      {/* Key Biomechanics Tiles */}
      <div className="grid grid-cols-3 gap-1.5">
        <StatTile
          label="Pinch Ratio"
          value={pinchRatio != null ? pinchRatio.toFixed(2) : "—"}
          accent={pinchRatio != null && pinchRatio < 0.42 ? "text-amber-300" : "text-white"}
        />
        <StatTile
          label="Palm Facing"
          value={palmFacing != null ? `${palmFacing >= 0 ? "+" : ""}${palmFacing.toFixed(2)}` : "—"}
          accent={palmFacing != null && palmFacing < 0.1 ? "text-rose-300" : "text-emerald-300"}
        />
        <StatTile
          label="Openness"
          value={hand ? `${Math.round(clamp01(hand.openness) * 100)}%` : "—"}
          accent="text-sky-200"
        />
      </div>

      {zt && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-[10px] text-emerald-200">
          <span>2-Hand Zoom ({zt.activeBand})</span>
          <strong>
            {zt.targetMultiplier >= 1
              ? `${zt.targetMultiplier.toFixed(1)}×`
              : `1/${(1 / Math.max(0.01, zt.targetMultiplier)).toFixed(1)}×`}
          </strong>
        </div>
      )}

      {diag?.blockReason && (
        <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-200">
          Guarded: {diag.blockReason}
        </div>
      )}
    </div>
  );
}

function PoseLiveInstrument({ frame }: { frame: SpatialFrame }) {
  const pose = frame.pose;
  const avatar = frame.avatar;
  const actions = frame.bodyActions;

  if (!pose && !avatar) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-3 text-center text-[10.5px] text-white/50">
        Step into view to inspect live 3D joints, foot-locking &amp; body posture.
      </div>
    );
  }

  const angles = pose?.jointAnglesDeg ? Object.entries(pose.jointAnglesDeg) : [];

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-3 gap-1.5">
        <StatTile
          label="Stance"
          value={(actions?.stance ?? actions?.locomotion ?? "standing").toUpperCase()}
          accent="text-emerald-300"
        />
        <StatTile
          label="Foot Skate"
          value={avatar ? `${avatar.footSkateMmPerSec.toFixed(1)} mm/s` : "—"}
          accent={avatar && avatar.footSkateMmPerSec < 8 ? "text-emerald-300" : "text-amber-200"}
        />
        <StatTile
          label="Rig"
          value={pose?.rigFormat ?? avatar?.sourceRig ?? "—"}
          accent="text-sky-200"
        />
      </div>

      {avatar && (
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile
            label="Feet Lock"
            value={`L:${avatar.footLock.left.locked ? "●" : "○"} R:${avatar.footLock.right.locked ? "●" : "○"}`}
            accent="text-emerald-300"
          />
          <StatTile
            label="Turn Yaw"
            value={`${Math.round(avatar.turnYawDeg)}°`}
            accent="text-white"
          />
          <StatTile
            label="Height"
            value={`${(pose?.bodyHeightM ?? avatar.scaleHeightM).toFixed(2)} m`}
            accent="text-sky-200"
          />
        </div>
      )}

      {actions && actions.activeActions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5">
          <span className="text-[9.5px] font-medium text-emerald-200/80">Firing:</span>
          {actions.activeActions.map((a) => (
            <span
              key={a}
              className="rounded bg-emerald-400/20 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-100"
            >
              {a}
            </span>
          ))}
        </div>
      )}

      {angles.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <div className="text-[9.5px] font-semibold text-white/80">Joint Angles</div>
          {angles.slice(0, 6).map(([k, deg]) => (
            <MeterBar
              key={k}
              label={humanizeBlendshape(k)}
              value={clamp01(deg / 180)}
              display={`${Math.round(deg)}°`}
              color="#a78bfa"
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SubjectsLiveInstrument({ frame }: { frame: SpatialFrame }) {
  const subs = frame.subjects ?? [];
  if (subs.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-3 text-center text-[10.5px] text-white/50">
        Waiting for people in frame — main-person prominence scores will appear here live.
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {subs.slice(0, 5).map((sub) => (
        <div
          key={sub.trackId}
          className={`space-y-1 rounded-xl border p-2 ${
            sub.isPrimaryOperator
              ? "border-emerald-400/40 bg-emerald-500/[0.09]"
              : "border-white/[0.07] bg-[#070A12]"
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[10.5px]">
            <span className="flex items-center gap-1.5 font-semibold text-white">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: sub.accentColor }}
              />
              {sub.displayName || sub.trackId}
              {sub.isPrimaryOperator && (
                <span className="rounded bg-emerald-400 px-1.5 py-0.5 text-[8.5px] font-bold text-[#05080D]">
                  MAIN PERSON
                </span>
              )}
            </span>
            <span className="font-mono text-[9.5px] text-white/60">
              {sub.speaking?.active ? "🎙 Speaking · " : ""}
              {sub.dwellSec != null ? `${sub.dwellSec.toFixed(1)}s` : ""}
            </span>
          </div>
          <MeterBar
            label="Lock Priority"
            value={clamp01(sub.operatorScore)}
            display={`${Math.round(clamp01(sub.operatorScore) * 100)}%`}
            color={sub.isPrimaryOperator ? "#34d399" : "#94a3b8"}
          />
        </div>
      ))}
    </div>
  );
}

function ObjectsLiveInstrument({
  frame,
  routingStatus,
}: {
  frame: SpatialFrame;
  routingStatus?: CategoryRoutingStatus;
}) {
  const objs = frame.objects ?? [];
  const fids = frame.semantics?.fiducials ?? [];
  const appliedPrompts = Array.isArray(routingStatus?.appliedParams?.openVocabPrompts)
    ? (routingStatus.appliedParams.openVocabPrompts as string[])
    : [];

  return (
    <div className="space-y-2">
      {appliedPrompts.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-emerald-400/20 bg-emerald-500/[0.07] px-2 py-1.5 text-[9.5px]">
          <span className="font-medium text-emerald-300">Active prompts:</span>
          {appliedPrompts.map((p) => (
            <span
              key={p}
              className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9px] text-white/90"
            >
              {p}
            </span>
          ))}
        </div>
      )}

      {objs.length === 0 && fids.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-3 text-center text-[10.5px] text-white/50">
          Hold up an object or printed AprilTag to inspect live confidence &amp; 6DoF distance.
        </div>
      ) : (
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          {objs.slice(0, 8).map((obj) => (
            <MeterBar
              key={`${obj.trackId}-${obj.label}`}
              label={
                obj.pose6DoF
                  ? `${obj.label} (${obj.pose6DoF.positionM.z.toFixed(2)}m)`
                  : obj.heldBySubjectId
                    ? `${obj.label} · Held`
                    : obj.label
              }
              value={obj.score}
              display={`${Math.round(clamp01(obj.score) * 100)}%`}
              color={obj.heldBySubjectId ? "#fb923c" : "#f59e0b"}
            />
          ))}
          {fids.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-1">
              {fids.map((f) => (
                <span
                  key={`${f.family}-${f.id}`}
                  className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-200"
                >
                  {f.family} #{f.id}
                  {f.pose6DoF ? ` · ${f.pose6DoF.positionM.z.toFixed(2)}m` : ""}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GenericCategoryInstrument({
  catId,
  frame,
  routingStatus,
}: {
  catId: CategoryId;
  frame: SpatialFrame;
  routingStatus?: CategoryRoutingStatus;
}) {
  if (catId === "face") return <FaceLiveInstrument frame={frame} />;
  if (catId === "hands") return <HandsLiveInstrument frame={frame} />;
  if (catId === "pose") return <PoseLiveInstrument frame={frame} />;
  if (catId === "subjects") return <SubjectsLiveInstrument frame={frame} />;
  if (catId === "objects") return <ObjectsLiveInstrument frame={frame} routingStatus={routingStatus} />;

  if (catId === "depth") {
    const d = frame.depth;
    if (!d) return <EmptyWaiting label="depth map" />;
    return (
      <div className="space-y-2">
        <div className="rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <MeterBar
            label="Subject Closeness"
            value={d.subjectDepthNorm}
            display={
              d.subjectDepthM != null
                ? `${d.subjectDepthM.toFixed(2)} m`
                : `${Math.round(clamp01(d.subjectDepthNorm) * 100)}%`
            }
            color="#38bdf8"
          />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="Mode" value={d.mode.toUpperCase()} accent="text-sky-200" />
          <StatTile label="Grid" value={`${d.width}×${d.height}`} accent="text-white" />
          <StatTile
            label="Range"
            value={
              d.nearM != null && d.farM != null
                ? `${d.nearM.toFixed(1)}–${d.farM.toFixed(1)}m`
                : frame.normals
                  ? "Normals ON"
                  : "Relative"
            }
            accent="text-emerald-300"
          />
        </div>
      </div>
    );
  }

  if (catId === "segmentation") {
    const s = frame.segmentation;
    if (!s) return <EmptyWaiting label="foreground cutout" />;
    return (
      <div className="space-y-2">
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <MeterBar
            label="Foreground Area"
            value={s.coverage}
            display={`${Math.round(clamp01(s.coverage) * 100)}%`}
            color="#e879f9"
          />
          {s.softAlphaFraction != null && (
            <MeterBar
              label="Hair Soft Edge"
              value={s.softAlphaFraction * 4}
              display={`${(s.softAlphaFraction * 100).toFixed(1)}%`}
              color="#c084fc"
            />
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="People" value={`${s.instanceCount}`} accent="text-fuchsia-200" />
          <StatTile label="Matte" value={s.isAlphaMatte ? "Hair Alpha" : "Mask"} accent="text-white" />
          <StatTile label="Grid" value={`${s.width}×${s.height}`} accent="text-white/80" />
        </div>
      </div>
    );
  }

  if (catId === "motion") {
    const mf = frame.motionFlow;
    if (!mf) return <EmptyWaiting label="motion flow" />;
    return (
      <div className="space-y-2">
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <MeterBar
            label="Motion Energy"
            value={clamp01(mf.magnitude / 12)}
            display={mf.magnitude.toFixed(2)}
            color="#38bdf8"
          />
          <BipolarMeter label="Flow X" value={mf.meanVx} maxAbs={10} unit="" color="#34d399" />
          <BipolarMeter label="Flow Y" value={mf.meanVy} maxAbs={10} unit="" color="#a78bfa" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="Points" value={`${frame.trackedPoints.length}`} accent="text-white" />
          <StatTile
            label="Loom / Div"
            value={mf.divergence != null ? mf.divergence.toFixed(2) : "—"}
            accent="text-sky-200"
          />
          <StatTile
            label="Trajectories"
            value={`${mf.trajectories?.length ?? 0}`}
            accent="text-emerald-300"
          />
        </div>
      </div>
    );
  }

  if (catId === "geometry") {
    const cal = frame.calibration3d;
    const edgeDensity = frame.edges?.density ?? null;
    return (
      <div className="space-y-2">
        {edgeDensity != null && (
          <div className="rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
            <MeterBar
              label="Edge Density"
              value={edgeDensity}
              display={`${Math.round(clamp01(edgeDensity) * 100)}%`}
              color="#38bdf8"
            />
          </div>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="Lines" value={`${frame.lines.length}`} accent="text-sky-200" />
          <StatTile
            label="Horizon Roll"
            value={cal ? `${cal.rollDeg.toFixed(1)}°` : "—"}
            accent="text-emerald-300"
          />
          <StatTile
            label="Vert. FOV"
            value={cal?.vfovDeg != null ? `${Math.round(cal.vfovDeg)}°` : "—"}
            accent="text-white"
          />
        </div>
      </div>
    );
  }

  if (catId === "preprocess") {
    const pre = frame.preprocess;
    if (!pre) return <EmptyWaiting label="scene brightness" />;
    return (
      <div className="space-y-2">
        <div className="rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <MeterBar
            label="Scene Luma"
            value={clamp01(pre.meanLuma / 255)}
            display={`${Math.round(pre.meanLuma)} / 255`}
            color={pre.boostApplied ? "#fbbf24" : "#34d399"}
          />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile
            label="Boost"
            value={pre.boostApplied ? "ACTIVE" : "Auto-Idle"}
            accent={pre.boostApplied ? "text-amber-300" : "text-white/75"}
          />
          <StatTile
            label="Gamma"
            value={pre.appliedGamma != null ? pre.appliedGamma.toFixed(2) : "1.00"}
            accent="text-white"
          />
          <StatTile
            label="Overhead"
            value={`${pre.addedLatencyMs.toFixed(1)}ms`}
            accent="text-emerald-300"
          />
        </div>
      </div>
    );
  }

  if (catId === "semantics") {
    const sem = frame.semantics;
    const ocr = sem?.ocrBlocks ?? [];
    const tags = sem?.sceneTags ?? [];
    return (
      <div className="space-y-2">
        {sem?.vlmAnswer && (
          <div className="rounded-xl border border-pink-400/25 bg-pink-500/[0.07] p-2.5 text-[10.5px] leading-relaxed text-pink-100">
            {sem.vlmAnswer}
          </div>
        )}
        {ocr.length > 0 && (
          <div className="space-y-1 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
            <div className="text-[9.5px] font-semibold text-white/75">
              Live OCR Text ({ocr.length})
            </div>
            <div className="flex flex-wrap gap-1">
              {ocr.slice(0, 10).map((b, i) => (
                <span
                  key={`${b.text}-${i}`}
                  className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9.5px] text-white"
                >
                  {b.text}
                </span>
              ))}
            </div>
          </div>
        )}
        {tags.length > 0 && (
          <div className="space-y-1 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
            {tags.slice(0, 5).map((t) => (
              <MeterBar
                key={t.label}
                label={t.label}
                value={t.score}
                display={`${Math.round(clamp01(t.score) * 100)}%`}
                color="#f472b6"
              />
            ))}
          </div>
        )}
        {!sem?.vlmAnswer && ocr.length === 0 && tags.length === 0 && (
          <EmptyWaiting label="OCR text or AI answer" />
        )}
      </div>
    );
  }

  if (catId === "audio" || catId === "acoustic") {
    const au = frame.audio;
    const ac = frame.acoustic;
    const dbNorm = au ? clamp01((au.rmsDb + 65) / 55) : 0;
    return (
      <div className="space-y-2">
        {au && (
          <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
            <MeterBar
              label="Mic Level"
              value={dbNorm}
              display={`${Math.round(au.rmsDb)} dB`}
              color={au.vadActive ? "#84cc16" : "#64748b"}
            />
            {au.vadProb != null && (
              <MeterBar
                label="Speech Prob"
                value={au.vadProb}
                display={`${Math.round(clamp01(au.vadProb) * 100)}%`}
                color="#34d399"
              />
            )}
          </div>
        )}
        {ac?.transcript && (
          <div className="rounded-xl border border-lime-400/25 bg-lime-500/[0.08] px-2.5 py-2 text-[10.5px] text-lime-100">
            “{ac.transcript}”
          </div>
        )}
        {ac?.topClasses && ac.topClasses.length > 0 && (
          <div className="space-y-1 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
            {ac.topClasses.slice(0, 5).map((c) => (
              <MeterBar
                key={c.label}
                label={c.label}
                value={c.score}
                display={`${Math.round(clamp01(c.score) * 100)}%`}
                color="#a3e635"
              />
            ))}
          </div>
        )}
        {!au && !ac && <EmptyWaiting label="microphone audio (click Enable Mic)" />}
      </div>
    );
  }

  if (catId === "affect" && frame.affect) {
    const af = frame.affect;
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="Emotion" value={af.dominantEmotion} accent="text-emerald-300" />
          <StatTile label="Blinks/min" value={`${Math.round(af.blinkRatePerMin)}`} accent="text-sky-200" />
          <StatTile label="Nod / Shake" value={`${af.nodSeq} / ${af.shakeSeq}`} accent="text-white" />
        </div>
        <div className="space-y-1.5 rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5">
          <BipolarMeter label="Valence" value={af.valence} maxAbs={1} unit="" color="#34d399" />
          <MeterBar label="Arousal" value={af.arousal} display={`${Math.round(af.arousal * 100)}%`} color="#fbbf24" />
          <MeterBar label="Focus" value={af.focusScore} display={`${Math.round(af.focusScore * 100)}%`} color="#38bdf8" />
          <MeterBar label="Fatigue" value={af.fatigueScore} display={`${Math.round(af.fatigueScore * 100)}%`} color="#fb7185" />
        </div>
      </div>
    );
  }

  if (catId === "biometrics" && frame.biometrics) {
    const bio = frame.biometrics;
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile
            label="Heart Rate"
            value={bio.bpm != null ? `${Math.round(bio.bpm)} BPM` : "Locking…"}
            accent="text-rose-300"
          />
          <StatTile
            label="HRV"
            value={bio.hrvMs != null ? `${Math.round(bio.hrvMs)} ms` : "—"}
            accent="text-emerald-300"
          />
          <StatTile
            label="Breathing"
            value={bio.breathingRpm != null ? `${bio.breathingRpm.toFixed(1)} rpm` : "—"}
            accent="text-sky-200"
          />
        </div>
        {bio.waveform.length > 4 && (
          <div className="rounded-xl border border-white/[0.07] bg-[#070A12] p-2">
            <svg viewBox="0 0 240 44" className="h-11 w-full">
              <polyline
                fill="none"
                stroke="#fb7185"
                strokeWidth="1.8"
                points={bio.waveform
                  .map(
                    (v, i) =>
                      `${((i / Math.max(1, bio.waveform.length - 1)) * 240).toFixed(1)},${(
                        40 -
                        clamp01(v) * 34
                      ).toFixed(1)}`,
                  )
                  .join(" ")}
              />
            </svg>
          </div>
        )}
      </div>
    );
  }

  if (catId === "optics" && frame.optics) {
    const op = frame.optics;
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          <StatTile label="Color Temp" value={`${Math.round(op.kelvin)}K`} accent="text-amber-200" />
          <StatTile label="Sharpness" value={`${Math.round(clamp01(op.sharpness) * 100)}%`} accent="text-emerald-300" />
          <StatTile
            label="Aesthetics"
            value={op.aestheticsScore != null ? op.aestheticsScore.toFixed(2) : "—"}
            accent="text-sky-200"
          />
        </div>
      </div>
    );
  }

  if (catId === "pointTrack" && frame.pointTrack) {
    const pt = frame.pointTrack;
    return (
      <div className="grid grid-cols-3 gap-1.5">
        <StatTile label="Lock" value={pt.active ? "TRACKING" : "Click Stage"} accent={pt.active ? "text-emerald-300" : "text-white/60"} />
        <StatTile label="Confidence" value={`${Math.round(clamp01(pt.confidence) * 100)}%`} accent="text-sky-200" />
        <StatTile label="Trail" value={`${pt.trail.length} pts`} accent="text-white" />
      </div>
    );
  }

  if (catId === "grounding" && frame.grounding) {
    const gr = frame.grounding;
    return (
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <StatTile label="Points" value={`${gr.points.length}`} accent="text-sky-300" />
          <StatTile label="Boxes" value={`${gr.boxes.length}`} accent="text-emerald-300" />
        </div>
        {gr.answer && (
          <div className="rounded-lg border border-sky-400/25 bg-sky-500/10 p-2 text-[10px] text-sky-100">
            {gr.answer}
          </div>
        )}
      </div>
    );
  }

  if (catId === "scene3d" && frame.scene3d) {
    const s3 = frame.scene3d;
    return (
      <div className="grid grid-cols-2 gap-1.5">
        <StatTile label="Mode" value={s3.mode} accent="text-purple-200" />
        <StatTile label="Points" value={`${(s3.pointCount ?? s3.points.length).toLocaleString()}`} accent="text-emerald-300" />
      </div>
    );
  }

  if (catId === "wildlifeDocs" && frame.wildlifeDocs) {
    const wd = frame.wildlifeDocs;
    return (
      <div className="grid grid-cols-2 gap-1.5">
        <StatTile label="Animals" value={`${wd.animals.length}`} accent="text-emerald-300" />
        <StatTile label="Document" value={wd.documentQuad ? "Locked Quad" : `${wd.paragraphs?.length ?? 0} lines`} accent="text-sky-200" />
      </div>
    );
  }

  const customOut = frame.customOutputs?.[catId];
  if (customOut) {
    return (
      <div className="rounded-xl border border-white/[0.07] bg-[#070A12] p-2.5 text-[10.5px] text-white/80">
        {customOut.label
          ? `${customOut.label}${customOut.scalar != null ? `: ${customOut.scalar}${customOut.scalarUnit ?? ""}` : ""}`
          : `${customOut.boxes?.length ?? 0} detections · ${customOut.points?.length ?? 0} points`}
      </div>
    );
  }

  return <EmptyWaiting label={getCategory(catId)?.shortName ?? catId} />;
}

function EmptyWaiting({ label }: { label: string }) {
  return (
    <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-2.5 text-center text-[10px] text-white/48">
      Waiting for live {label} output…
    </div>
  );
}

/**
 * Human-First Live Model X-Ray:
 * - Visualizes ALL live signals firing from the active model(s) at 10Hz with real meters,
 *   radars, 52 ARKit expression bars, finger curls, foot-lock gauges & object confidence bars.
 * - Never clutters the screen with `=—` unsupported fields; collapses upgrade suggestions &
 *   raw machine-readable signals / `:8770` audit cleanly underneath.
 */
export function ModelSignalsXRay({
  categories,
  onOpenLens,
  compact = false,
  embedded = false,
}: ModelSignalsXRayProps) {
  const tracker = useSpatialTracker();
  const [frame, setFrame] = useState<SpatialFrame>(() => tracker.channel.getLatestFrame());
  const [rawOpen, setRawOpen] = useState(false);
  const [upgradesOpen, setUpgradesOpen] = useState(false);
  const [auditReport, setAuditReport] = useState<BackendAuditReport | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);

  useEffect(() => {
    let lastMs = 0;
    const unsub = tracker.channel.subscribe((f) => {
      const now = f.timestampMs || performance.now();
      if (now - lastMs < 100) return;
      lastMs = now;
      setFrame(f);
    });
    return unsub;
  }, [tracker.channel]);

  const targetCategories: CategoryId[] =
    categories && categories.length > 0
      ? [...categories]
      : Object.entries(tracker.config.router)
          .filter(([, slot]) => slot?.enabled)
          .map(([k]) => k as CategoryId);

  const subscribedSet = new Set(tracker.requestedSignals);
  const manualSet = new Set(tracker.manualRequestedSignals);

  const refreshAudit = async () => {
    setAuditLoading(true);
    try {
      const report = await tracker.fetchBackendAudit();
      setAuditReport(report);
    } finally {
      setAuditLoading(false);
    }
  };

  if (targetCategories.length === 0) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#0F131D] p-3 text-[11px] text-white/55">
        Enable any category to inspect its live model signals.
      </div>
    );
  }

  return (
    <div
      className={
        embedded
          ? "space-y-3"
          : "space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0F131D] p-3"
      }
    >
      {!embedded && (
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-white">
            <Eye size={13} className="text-sky-300" />
            Live Model X-Ray
          </span>
          <span className="font-mono text-[9.5px] text-white/45">
            {tracker.running ? `${frame.source.fps} FPS` : "Standby"}
          </span>
        </div>
      )}

      <div className={compact && !embedded ? "max-h-[340px] space-y-3 overflow-y-auto pr-0.5" : "space-y-3"}>
        {targetCategories.map((catId) => {
          const cat = getCategory(catId);
          const dims = getCategoryDimensions(catId);
          const rs = tracker.summary.routingStatus[catId] ?? frame.routingStatus?.[catId];
          const modelId =
            rs?.actualModelId ??
            frame.activeEngines[catId] ??
            tracker.config.router[catId]?.primaryEngineId ??
            tracker.defaults.categoryDefaults[catId] ??
            "";

          // Collect unique demand-gated signals on natively supported dimensions
          const demandSignals = Array.from(
            new Set(
              dims
                .filter((d) => getModelDimensionSupport(modelId, d.id, tracker.engines) !== "unsupported")
                .flatMap((d) => d.requestedSignals ?? []),
            ),
          );

          // Unsupported / upgradeable dimensions (hidden cleanly in disclosure)
          const upgradeDims = dims.filter((d) => {
            const sup = getModelDimensionSupport(modelId, d.id, tracker.engines);
            return sup !== "native";
          });

          const latMs = rs?.latencyMs != null && rs.latencyMs > 0 ? Math.round(rs.latencyMs) : null;

          return (
            <section
              key={catId}
              className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#0B0F19] p-3"
            >
              {/* Model Header Strip */}
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        rs?.state === "live"
                          ? "bg-emerald-400"
                          : rs?.state === "unavailable" || rs?.state === "fallback"
                            ? "bg-rose-400"
                            : rs?.state === "on-demand"
                              ? "bg-indigo-300"
                              : "animate-pulse bg-sky-300"
                      }`}
                    />
                    <span className="truncate text-[12px] font-semibold text-white">
                      {cat?.shortName ?? catId}
                    </span>
                    <span className="truncate text-[10.5px] text-white/50">
                      · {getHumanEngineNameById(modelId, tracker.engines)}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                  {rs?.runtimeTag && (
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-white/70">
                      {rs.runtimeTag}
                    </span>
                  )}
                  {latMs != null && (
                    <span className="rounded bg-emerald-400/12 px-1.5 py-0.5 text-emerald-200">
                      {latMs}ms
                    </span>
                  )}
                </div>
              </div>

              {/* LIVE HUMAN-FIRST VISUAL INSTRUMENT */}
              <GenericCategoryInstrument catId={catId} frame={frame} routingStatus={rs} />

              {/* Optional 1-Click Heavy Payloads (Only when model supports demand-gated streams) */}
              {demandSignals.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2">
                  <span className="text-[9.5px] font-medium text-white/45">Extra streams:</span>
                  {demandSignals.map((sig) => {
                    const active = subscribedSet.has(sig);
                    const pinned = manualSet.has(sig);
                    return (
                      <button
                        key={sig}
                        type="button"
                        onClick={() => tracker.toggleManualRequestedSignal(sig)}
                        className={`rounded-lg border px-2 py-0.5 text-[9.5px] font-medium transition ${
                          pinned
                            ? "border-emerald-400/50 bg-emerald-500/18 text-emerald-100"
                            : active
                              ? "border-sky-400/45 bg-sky-500/15 text-sky-200"
                              : "border-white/10 bg-white/[0.03] text-white/60 hover:border-white/25 hover:text-white"
                        }`}
                      >
                        {pinned ? "★ " : active ? "● " : "+ "}
                        {DEMAND_SIGNAL_LABELS[sig] ?? sig}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Quiet Upgrade / Other Dimensions Disclosure */}
              {upgradeDims.length > 0 && (
                <div className="border-t border-white/[0.06] pt-1.5">
                  <button
                    type="button"
                    onClick={() => setUpgradesOpen((v) => !v)}
                    className="flex w-full items-center justify-between text-[10px] text-white/45 hover:text-white/75"
                  >
                    <span className="inline-flex items-center gap-1">
                      {upgradesOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      Not native on this model ({upgradeDims.length})
                    </span>
                    <span className="text-[9px] text-emerald-300/70">Upgrade options</span>
                  </button>
                  {upgradesOpen && (
                    <div className="mt-1.5 space-y-1">
                      {upgradeDims.map((dim) => {
                        const sup = getModelDimensionSupport(modelId, dim.id, tracker.engines);
                        const alt = findNativeModelsForDimension(dim.id, tracker.engines).find(
                          (m) => m.available && m.id !== modelId,
                        );
                        return (
                          <div
                            key={dim.id}
                            className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.025] px-2 py-1 text-[10px]"
                          >
                            <div className="min-w-0">
                              <span className="text-white/75">{dim.shortLabel}</span>
                              <span className="ml-1.5 font-mono text-[8.5px] text-white/40 uppercase">
                                {sup === "derived" ? "Proxy" : "Unavailable"}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {alt && (
                                <button
                                  type="button"
                                  onClick={() => tracker.switchSessionModel(catId, alt.id)}
                                  className="inline-flex items-center gap-0.5 rounded border border-emerald-400/35 bg-emerald-500/12 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                                >
                                  <Zap size={8} />
                                  {alt.shortLabel}
                                </button>
                              )}
                              {onOpenLens && (
                                <button
                                  type="button"
                                  onClick={() => onOpenLens(catId, dim.gymScenarioId)}
                                  className="inline-flex items-center gap-0.5 rounded border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-white/75 hover:bg-white/10"
                                >
                                  <Sparkles size={8} />
                                  Lens
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Collapsible Developer Raw Signals + Model Contract & :8770 Audit */}
      <div className="rounded-xl border border-white/[0.07] bg-[#070A12] px-2.5 py-2">
        <button
          type="button"
          onClick={() => setRawOpen((v) => !v)}
          className="flex w-full items-center justify-between text-[10px] font-medium text-white/55 hover:text-white/85"
        >
          <span className="inline-flex items-center gap-1.5">
            {rawOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            <Code2 size={11} className="text-sky-300/75" />
            Raw Signals &amp; Model Contract
          </span>
          <span className="font-mono text-[9px] text-white/35">For engineers / AI</span>
        </button>

        {rawOpen && (
          <div className="mt-2 space-y-2.5 border-t border-white/[0.07] pt-2">
            {/* Active Routing Contracts */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[9.5px] font-semibold text-white/70">
                  <Shield size={10} className="text-sky-300" /> Applied Parameters
                </span>
                <button
                  type="button"
                  disabled={auditLoading || !tracker.serviceConnected}
                  onClick={() => void refreshAudit()}
                  className="inline-flex items-center gap-1 rounded border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[9px] text-white/75 hover:bg-white/10 disabled:opacity-40"
                >
                  <RefreshCw size={9} className={auditLoading ? "animate-spin" : ""} />
                  {auditLoading ? "Auditing…" : ":8770 p50/p95"}
                </button>
              </div>
              {targetCategories.map((catId) => {
                const rs = tracker.summary.routingStatus[catId];
                if (!rs) return null;
                const applied = rs.appliedParams ? Object.entries(rs.appliedParams) : [];
                return (
                  <div
                    key={catId}
                    className="rounded-lg border border-white/[0.06] bg-black/35 px-2 py-1.5 font-mono text-[9px]"
                  >
                    <div className="flex items-center justify-between gap-2 text-white/85">
                      <span className="truncate">
                        {catId}: {rs.actualModelId ?? rs.requestedModelId}
                      </span>
                      <span className="shrink-0 text-emerald-300">
                        {rs.state}
                        {rs.latencyMs != null ? ` · ${Math.round(rs.latencyMs)}ms` : ""}
                      </span>
                    </div>
                    {applied.length > 0 && (
                      <div className="mt-0.5 truncate text-emerald-200/75">
                        ✓ {applied.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : String(v)}`).join(" · ")}
                      </div>
                    )}
                    {rs.lastError && (
                      <div className="mt-0.5 truncate text-rose-300">err: {rs.lastError}</div>
                    )}
                  </div>
                );
              })}
            </div>

            {auditReport && (
              <div className="space-y-1">
                <div className="text-[9px] text-white/45">Local Router (:8770) Rolling Latency</div>
                {auditReport.models
                  .filter((m) => m.runs > 0 || m.errors > 0)
                  .map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between rounded bg-white/[0.03] px-2 py-1 font-mono text-[9px] text-white/75"
                    >
                      <span className="truncate">{m.shortLabel}</span>
                      <span>
                        p50 {m.p50Ms ?? "—"} / p95 {m.p95Ms ?? "—"}ms · {m.runs}r
                      </span>
                    </div>
                  ))}
              </div>
            )}

            {/* Exact Signal Paths */}
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1 text-[9.5px] font-semibold text-white/70">
                <Activity size={10} className="text-emerald-300" /> Raw Frame Paths
              </div>
              {targetCategories.map((catId) => {
                const dims = getCategoryDimensions(catId);
                const modelId =
                  frame.activeEngines[catId] ?? tracker.config.router[catId]?.primaryEngineId ?? "";
                const nativePaths = Array.from(
                  new Set(
                    dims
                      .filter((d) => getModelDimensionSupport(modelId, d.id, tracker.engines) !== "unsupported")
                      .flatMap((d) => d.signalPaths),
                  ),
                );
                if (nativePaths.length === 0) return null;
                return (
                  <div
                    key={catId}
                    className="flex flex-wrap gap-x-2.5 gap-y-0.5 rounded-lg border border-white/[0.06] bg-black/35 p-2 font-mono text-[8.5px]"
                  >
                    {nativePaths.map((p) => {
                      const val = readFrameSignalPath(frame, p);
                      const live = val !== null && val !== undefined;
                      return (
                        <span key={p} className={live ? "text-emerald-200/85" : "text-white/35"}>
                          {p.replace(/\.0\./g, "[0].")}=<strong>{formatSignalValue(val)}</strong>
                        </span>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
