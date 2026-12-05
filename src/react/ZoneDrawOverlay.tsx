"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Minus, Pentagon, Sparkles, Trash2, X } from "lucide-react";
import type { SpatialZoneDefinition, SpatialZoneTarget } from "../core/spatial-zones";
import type { Vec2 } from "../protocol";
import { computeCoverRect } from "./overlays/heatmap-helpers";

export type ZoneDrawToolMode = "polygon-2d" | "line-2d";

export interface ZoneDrawOverlayProps {
  active: boolean;
  /** Source media dimensions used to map stage pointer clicks 1:1 through CSS `object-cover` */
  sourceWidth: number;
  sourceHeight: number;
  zones: readonly SpatialZoneDefinition[];
  onAddZone: (zone: SpatialZoneDefinition) => void;
  onRemoveZone?: (zoneId: string) => void;
  onClose: () => void;
}

const ALL_ZONE_TARGETS: SpatialZoneTarget[] = [
  "hand-index",
  "hand-palm",
  "pose-wrist",
  "face",
  "object",
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Interactive 2D Zone & Tripwire Drawing Overlay for Studio Sandbox.
 * Maps pointer coordinates inversely through `computeCoverRect` so polygons and tripwires
 * drawn over portrait or landscape Vault clips align 1:1 with normalized `[0..1]` perception coordinates.
 */
export function ZoneDrawOverlay({
  active,
  sourceWidth,
  sourceHeight,
  zones,
  onAddZone,
  onRemoveZone,
  onClose,
}: ZoneDrawOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<ZoneDrawToolMode>("polygon-2d");
  const [draftPoints, setDraftPoints] = useState<Vec2[]>([]);
  const [label, setLabel] = useState("");
  const [target, setTarget] = useState<SpatialZoneTarget>("hand-index");
  const [lineDirection, setLineDirection] = useState<"both" | "positive" | "negative">("both");
  const [objectLabelsRaw, setObjectLabelsRaw] = useState("");
  const [boxSize, setBoxSize] = useState({ w: 640, h: 360 });

  useEffect(() => {
    if (!active) {
      setDraftPoints([]);
      return;
    }
    const el = surfaceRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }
  }, [active]);

  if (!active) return null;

  const cover = computeCoverRect(boxSize.w, boxSize.h, sourceWidth, sourceHeight);

  const clientToNorm = (clientX: number, clientY: number): Vec2 | null => {
    const el = surfaceRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const c = computeCoverRect(rect.width, rect.height, sourceWidth, sourceHeight);
    const nx = clamp01((px - c.x) / Math.max(1, c.width));
    const ny = clamp01((py - c.y) / Math.max(1, c.height));
    return { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)) };
  };

  const normToSvg = (pt: Vec2): { x: number; y: number } => ({
    x: cover.x + pt.x * cover.width,
    y: cover.y + pt.y * cover.height,
  });

  const commitZone = (pts: Vec2[]) => {
    const idx = zones.length + 1;
    const cleanLabel = label.trim() || (mode === "polygon-2d" ? `Zone ${idx}` : `Tripwire ${idx}`);
    const id =
      cleanLabel
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || `zone-${idx}`;
    const uniqueId = zones.some((z) => z.id === id) ? `${id}-${Date.now().toString(36).slice(-3)}` : id;
    const targets: SpatialZoneTarget[] = ALL_ZONE_TARGETS.includes(target) ? [target] : ["hand-index"];
    const objectLabels =
      target === "object"
        ? objectLabelsRaw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    if (mode === "polygon-2d" && pts.length >= 3) {
      onAddZone({
        id: uniqueId,
        label: cleanLabel,
        kind: "polygon-2d",
        points: pts,
        targets,
        ...(objectLabels.length > 0 ? { objectLabels } : {}),
        color: "#34d399",
      });
      setDraftPoints([]);
      setLabel("");
    } else if (mode === "line-2d" && pts.length >= 2) {
      onAddZone({
        id: uniqueId,
        label: cleanLabel,
        kind: "line-2d",
        a: pts[0],
        b: pts[1],
        direction: lineDirection,
        targets,
        ...(objectLabels.length > 0 ? { objectLabels } : {}),
        cooldownMs: 350,
        color: "#38bdf8",
      });
      setDraftPoints([]);
      setLabel("");
    }
  };

  const dropInstantPreset = (kind: "desk-zone" | "center-tripwire") => {
    const idx = zones.length + 1;
    if (kind === "desk-zone") {
      onAddZone({
        id: `desk-zone-${idx}`,
        label: idx === 1 ? "Desk Zone" : `Desk Zone ${idx}`,
        kind: "polygon-2d",
        points: [
          { x: 0.24, y: 0.32 },
          { x: 0.76, y: 0.32 },
          { x: 0.76, y: 0.82 },
          { x: 0.24, y: 0.82 },
        ],
        targets: ["hand-index", "hand-palm"],
        color: "#32b877",
      });
    } else {
      onAddZone({
        id: `tripwire-${idx}`,
        label: idx === 1 ? "Center Tripwire" : `Tripwire ${idx}`,
        kind: "line-2d",
        a: { x: 0.22, y: 0.5 },
        b: { x: 0.78, y: 0.5 },
        direction: "both",
        targets: ["hand-index", "hand-palm"],
        cooldownMs: 350,
        color: "#ff7a2c",
      });
    }
    setDraftPoints([]);
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-zone-toolbar]")) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    if (mode === "line-2d") {
      const next = [...draftPoints, pt];
      if (next.length >= 2) {
        commitZone(next);
      } else {
        setDraftPoints(next);
      }
      return;
    }
    setDraftPoints((prev) => [...prev, pt]);
  };

  return (
    <div
      ref={surfaceRef}
      data-testid="zone-draw-overlay"
      onClick={handleStageClick}
      className="absolute inset-0 z-30 cursor-crosshair select-none"
    >
      {/* Interactive SVG preview aligned through computeCoverRect */}
      <svg className="pointer-events-none h-full w-full">
        {draftPoints.length >= 2 && (
          <polyline
            points={draftPoints
              .map((p) => {
                const s = normToSvg(p);
                return `${s.x},${s.y}`;
              })
              .join(" ")}
            fill={mode === "polygon-2d" && draftPoints.length >= 3 ? "rgba(52,211,153,0.18)" : "none"}
            stroke={mode === "polygon-2d" ? "#34d399" : "#38bdf8"}
            strokeWidth={2}
            strokeDasharray="6 4"
          />
        )}
        {draftPoints.map((p, idx) => {
          const s = normToSvg(p);
          return (
            <circle
              key={`${p.x}-${p.y}-${idx}`}
              cx={s.x}
              cy={s.y}
              r={4.5}
              fill="#0b101b"
              stroke={mode === "polygon-2d" ? "#34d399" : "#38bdf8"}
              strokeWidth={2}
            />
          );
        })}
      </svg>

      {/* Compact floating toolbar */}
      <div
        data-zone-toolbar
        className="absolute top-2.5 right-2.5 flex flex-wrap items-center gap-1.5 rounded-[6px] border border-[#333333] bg-[#1d1d1d]/94 px-2.5 py-1.5 text-[11px] text-[#dddddd] shadow-xl backdrop-blur-md"
      >
        <button
          type="button"
          onClick={() => {
            setMode("polygon-2d");
            setDraftPoints([]);
          }}
          className={`inline-flex items-center gap-1 rounded-[4px] px-2 py-1 font-medium transition ${
            mode === "polygon-2d"
              ? "bg-[#23201e] text-[#ff7a2c]"
              : "text-[#888888] hover:text-[#e8e8e8]"
          }`}
        >
          <Pentagon size={11} />
          Polygon
        </button>
        <button
          type="button"
          onClick={() => {
            setMode("line-2d");
            setDraftPoints([]);
          }}
          className={`inline-flex items-center gap-1 rounded-[4px] px-2 py-1 font-medium transition ${
            mode === "line-2d"
              ? "bg-[#23201e] text-[#ff7a2c]"
              : "text-[#888888] hover:text-[#e8e8e8]"
          }`}
        >
          <Minus size={11} />
          Tripwire
        </button>

        <button
          type="button"
          data-testid="zone-instant-desk-btn"
          title="Drop a ready-made Desk Zone in one click"
          onClick={() => dropInstantPreset("desk-zone")}
          className="inline-flex items-center gap-1 rounded-[4px] border border-[#ff7a2c]/45 bg-[#23201e] px-2 py-1 font-medium text-[#ff7a2c] transition hover:bg-[#ff7a2c] hover:text-[#1d1d1d]"
        >
          <Sparkles size={10} />
          + Desk Zone
        </button>
        <button
          type="button"
          data-testid="zone-instant-tripwire-btn"
          title="Drop a ready-made horizontal counting Tripwire in one click"
          onClick={() => dropInstantPreset("center-tripwire")}
          className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 font-medium text-[#dddddd] transition hover:border-[#ff7a2c] hover:text-[#e8e8e8]"
        >
          + Tripwire
        </button>

        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Zone name…"
          className="w-24 rounded-[4px] border border-[#333333] bg-[#141414] px-2 py-1 text-[10.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
        />

        <select
          aria-label="Zone target"
          value={target}
          onChange={(e) => setTarget(e.target.value as SpatialZoneTarget)}
          className="rounded-[4px] border border-[#333333] bg-[#141414] px-1.5 py-1 text-[10.5px] text-[#e8e8e8] outline-none"
        >
          <option value="hand-index" className="bg-[#242424]">Hand Index</option>
          <option value="hand-palm" className="bg-[#242424]">Hand Palm</option>
          <option value="pose-wrist" className="bg-[#242424]">Pose Wrist</option>
          <option value="face" className="bg-[#242424]">Face</option>
          <option value="object" className="bg-[#242424]">Object</option>
        </select>

        {mode === "line-2d" && (
          <select
            aria-label="Tripwire direction"
            value={lineDirection}
            onChange={(e) => setLineDirection(e.target.value as "both" | "positive" | "negative")}
            className="rounded-[4px] border border-[#333333] bg-[#141414] px-1.5 py-1 text-[10.5px] text-[#e8e8e8] outline-none"
          >
            <option value="both" className="bg-[#242424]">Both ↕</option>
            <option value="positive" className="bg-[#242424]">Positive +</option>
            <option value="negative" className="bg-[#242424]">Negative −</option>
          </select>
        )}

        {target === "object" && (
          <input
            type="text"
            aria-label="Object label filter"
            value={objectLabelsRaw}
            onChange={(e) => setObjectLabelsRaw(e.target.value)}
            placeholder="labels (e.g. cup, phone)"
            className="w-32 rounded-[4px] border border-[#333333] bg-[#141414] px-2 py-1 text-[10.5px] text-[#e8e8e8] outline-none focus:border-[#ff7a2c]"
          />
        )}

        {mode === "polygon-2d" && draftPoints.length >= 3 && (
          <button
            type="button"
            onClick={() => commitZone(draftPoints)}
            className="inline-flex items-center gap-1 rounded-[4px] bg-[#ff7a2c] px-2 py-1 font-semibold text-[#1d1d1d] hover:opacity-90"
          >
            <Check size={11} />
            Finish ({draftPoints.length})
          </button>
        )}

        {draftPoints.length > 0 && (
          <button
            type="button"
            title="Clear draft points"
            onClick={() => setDraftPoints([])}
            className="rounded-[4px] border border-[#333333] px-1.5 py-1 text-[#aaaaaa] hover:text-[#e8e8e8]"
          >
            <Trash2 size={11} />
          </button>
        )}

        <button
          type="button"
          title="Done drawing"
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#242424] px-2 py-1 text-[#dddddd] hover:border-[#555555] hover:text-[#e8e8e8]"
        >
          <X size={11} />
          Done
        </button>
      </div>

      {/* Bottom hint bar */}
      <div
        data-zone-toolbar
        className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-[4px] border border-[#333333] bg-[#1d1d1d]/90 px-3 py-1 font-mono text-[10px] text-[#bbbbbb] backdrop-blur-md"
      >
        {mode === "polygon-2d"
          ? `Click stage to place polygon vertices (${draftPoints.length} placed${draftPoints.length >= 3 ? " — click Finish to save" : ", need ≥3"})`
          : `Click 2 points on stage to place a tripwire (${draftPoints.length}/2)`}
      </div>

      {onRemoveZone && zones.length > 0 && (
        <div
          data-zone-toolbar
          className="absolute bottom-2.5 left-2.5 flex max-w-[45%] flex-wrap gap-1"
        >
          {zones.map((z) => (
            <span
              key={z.id}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[#333333] bg-[#1d1d1d]/90 px-2 py-0.5 text-[10px] text-[#dddddd]"
            >
              {z.label}
              <button
                type="button"
                aria-label={`Delete zone ${z.label}`}
                onClick={() => onRemoveZone(z.id)}
                className="text-[#888888] hover:text-rose-300"
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
