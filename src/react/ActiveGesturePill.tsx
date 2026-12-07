"use client";

import { useEffect, useRef, useState } from "react";
import type {
  ActionChannelId,
  SpatialFrame,
  SpatialGestureConnection,
  SpatialGestureKind,
  UxProfileConfig,
} from "../protocol";
import { useSpatialTracker } from "./provider";

export interface ActiveGesturePillProps {
  /** "inline" for headers/strips, "floating" for canvas overlays (Sandbox, /motor PiP) */
  variant?: "inline" | "floating";
  /** True for non-gesture Solo perception scenarios (Depth, Objects, Cutout, Face, etc.) */
  perceptionOnly?: boolean;
  /** Render compact FPS + hand count on the right edge */
  showTelemetry?: boolean;
  /** Optional short context tag (e.g. "Live Preview: Sky Navigation") */
  contextLabel?: string;
  className?: string;
}

export interface LiveGesturePillState {
  active: boolean;
  channel: ActionChannelId | null;
  gesture: SpatialGestureKind;
  phase: "idle" | "approaching" | "locked" | "grace" | "blocked";
  label: string;
  accentHex: string;
  progress: number | null;
  fps: number;
  handsCount: number;
}

const DROP_TO_IDLE_HOLD_MS = 100;
const STEADY_POLL_MS = 65;

function gestureToChannel(g: SpatialGestureKind): ActionChannelId | null {
  switch (g) {
    case "point":
      return "aim";
    case "pinch-tap":
      return "select";
    case "grab-pan":
      return "pan";
    case "two-hand-scale":
      return "zoom";
    case "open-palm":
      return "close";
    default:
      return null;
  }
}

function formatConnectionLabel(conn: SpatialGestureConnection): {
  label: string;
  accentHex: string;
  progress: number | null;
} {
  if (conn.topology === "span") {
    const band = conn.metric?.band;
    const accentHex =
      band === "wide"
        ? "#fbbf24"
        : band === "shoulder"
          ? "#c084fc"
          : band === "head"
            ? "#38bdf8"
            : "#34d399";
    let magText = "";
    if (conn.metric && conn.metric.unit === "×") {
      if (conn.metric.value >= 1.04) {
        magText = `${conn.metric.value >= 10 ? conn.metric.value.toFixed(0) : conn.metric.value.toFixed(1)}×`;
      } else if (conn.metric.value <= 0.96 && conn.metric.value > 0.001) {
        const inv = 1 / conn.metric.value;
        magText = `÷${inv >= 10 ? inv.toFixed(0) : inv.toFixed(1)}`;
      } else {
        magText = "1.0×";
      }
    }
    return {
      label: magText ? `2-Hand Zoom · ${magText}` : conn.label || "2-Hand Zoom",
      accentHex,
      progress: null,
    };
  }

  if (conn.topology === "tether") {
    return {
      label: conn.label || "Pinch Drag · 1:1 Pan",
      accentHex: "#38bdf8",
      progress: null,
    };
  }

  if (conn.topology === "point") {
    return {
      label: conn.label || "Select · Pinch Lock",
      accentHex: "#facc15",
      progress: conn.metric ? Math.max(0, Math.min(1, conn.metric.normalized)) : null,
    };
  }

  if (conn.topology === "arc") {
    return {
      label: conn.label || "Hold…",
      accentHex: conn.channel === "close" ? "#fb7185" : "#34d399",
      progress: conn.metric ? Math.max(0, Math.min(1, conn.metric.normalized)) : null,
    };
  }

  if (conn.topology === "depth-axis") {
    return {
      label: conn.label || "Depth Zoom",
      accentHex: "#38bdf8",
      progress: null,
    };
  }

  return {
    label: conn.label || "Triggered",
    accentHex: conn.channel === "close" ? "#fb7185" : "#facc15",
    progress: null,
  };
}

function formatAimLabel(profile: UxProfileConfig): string {
  switch (profile.bindings.aim) {
    case "eye-gaze":
      return "Aiming · Eye Gaze";
    case "head-steer":
      return "Aiming · Head Tilt";
    case "index-ray":
      return "Aiming · Index Finger";
    case "palm-center":
      return "Aiming · Open Hand";
    default:
      return "Aiming · Hand";
  }
}

function formatBlockedCue(reason: string): string {
  const r = reason.toLowerCase();
  if (r.includes("rest")) return "Rest Zone · Lift hand slightly";
  if (r.includes("small") || r.includes("far")) return "Move hand closer";
  if (r.includes("confidence") || r.includes("light")) return "Low confidence · Hold steady";
  if (r.includes("edge")) return "Center hand in frame";
  return reason.length > 32 ? `${reason.slice(0, 31)}…` : reason;
}

function deriveRawPillState(
  frame: SpatialFrame,
  profile: UxProfileConfig,
  fps: number,
): LiveGesturePillState {
  const c = frame.controls;
  const handsCount = frame.hands.length;
  const conn = c.connection ?? null;

  if (conn && !(conn.phase === "approaching" && (conn.topology === "point" || conn.topology === "span"))) {
    const info = formatConnectionLabel(conn);
    return {
      active: true,
      channel: conn.channel,
      gesture: c.gesture,
      phase: conn.phase,
      label: info.label,
      accentHex: info.accentHex,
      progress: info.progress,
      fps,
      handsCount,
    };
  }

  if (c.gesture !== "idle") {
    const channel = gestureToChannel(c.gesture);
    if (c.gesture === "point") {
      return {
        active: true,
        channel: "aim",
        gesture: "point",
        phase: "locked",
        label: formatAimLabel(profile),
        accentHex: "#34d399",
        progress: null,
        fps,
        handsCount,
      };
    }
    if (c.gesture === "pinch-tap") {
      return {
        active: true,
        channel: "select",
        gesture: "pinch-tap",
        phase: "locked",
        label: "Select · Target Lock",
        accentHex: "#facc15",
        progress: null,
        fps,
        handsCount,
      };
    }
    if (c.gesture === "grab-pan") {
      return {
        active: true,
        channel: "pan",
        gesture: "grab-pan",
        phase: "locked",
        label:
          profile.bindings.pan === "pinch-drag"
            ? "Pinch Drag · 1:1 Pan"
            : "Fist Drag · 1:1 Pan",
        accentHex: "#38bdf8",
        progress: null,
        fps,
        handsCount,
      };
    }
    if (c.gesture === "two-hand-scale") {
      return {
        active: true,
        channel: "zoom",
        gesture: "two-hand-scale",
        phase: "locked",
        label: "2-Hand Zoom",
        accentHex: "#c084fc",
        progress: null,
        fps,
        handsCount,
      };
    }
    return {
      active: true,
      channel,
      gesture: c.gesture,
      phase: "locked",
      label: profile.bindings.close === "swipe-away" ? "Swipe · Clear" : "Open Palm · Clear",
      accentHex: "#fb7185",
      progress: null,
      fps,
      handsCount,
    };
  }

  const blocked = c.diagnostics?.blockReason;
  if (blocked && handsCount > 0) {
    return {
      active: false,
      channel: null,
      gesture: "idle",
      phase: "blocked",
      label: formatBlockedCue(blocked),
      accentHex: "#f59e0b",
      progress: null,
      fps,
      handsCount,
    };
  }

  const readyLabel =
    profile.bindings.aim === "eye-gaze"
      ? "Ready · Look to aim"
      : profile.bindings.aim === "head-steer"
        ? "Ready · Turn head to aim"
        : "Ready · Raise hand";

  return {
    active: false,
    channel: null,
    gesture: "idle",
    phase: "idle",
    label: readyLabel,
    accentHex: "#94a3b8",
    progress: null,
    fps,
    handsCount,
  };
}

/**
 * Shared live gesture-channel hook with asymmetric anti-strobe hysteresis:
 * - 0 ms lag on engage or active-channel change
 * - ~100 ms calm hold ONLY on drop-to-idle while a hand is still visible
 */
export function useLiveGestureState(): LiveGesturePillState {
  const tracker = useSpatialTracker();
  const profileRef = useRef(tracker.activeUxProfile);
  const fpsRef = useRef(tracker.summary.fps);

  const [state, setState] = useState<LiveGesturePillState>(() =>
    deriveRawPillState(
      tracker.channel.getLatestFrame(),
      tracker.activeUxProfile,
      tracker.summary.fps,
    ),
  );

  const committedRef = useRef<LiveGesturePillState>(state);
  const idleSinceRef = useRef<number>(0);
  const lastEmitMsRef = useRef<number>(0);

  useEffect(() => {
    profileRef.current = tracker.activeUxProfile;
    fpsRef.current = tracker.summary.fps;
    const latest = deriveRawPillState(
      tracker.channel.getLatestFrame(),
      tracker.activeUxProfile,
      tracker.summary.fps,
    );
    if (!committedRef.current.active && latest.label !== committedRef.current.label) {
      committedRef.current = latest;
      setState(latest);
    }
  }, [tracker.activeUxProfile, tracker.summary.fps, tracker.channel]);

  useEffect(() => {
    const handleFrame = (frame: SpatialFrame) => {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const next = deriveRawPillState(frame, profileRef.current, fpsRef.current);
      const prev = committedRef.current;

      // 0 ms engage: any active state or active-state change commits immediately
      if (next.active) {
        idleSinceRef.current = 0;
        const criticalChange =
          !prev.active ||
          prev.channel !== next.channel ||
          prev.phase !== next.phase ||
          prev.label !== next.label;
        if (criticalChange || now - lastEmitMsRef.current >= STEADY_POLL_MS) {
          committedRef.current = next;
          lastEmitMsRef.current = now;
          setState(next);
        }
        return;
      }

      // Drop-to-idle hysteresis (~100 ms) ONLY when dropping from an active gesture while a hand is still visible
      if (prev.active && next.handsCount > 0) {
        if (idleSinceRef.current === 0) {
          idleSinceRef.current = now;
        }
        if (now - idleSinceRef.current < DROP_TO_IDLE_HOLD_MS) {
          return;
        }
      }

      idleSinceRef.current = 0;
      const idleChange =
        prev.active !== next.active ||
        prev.phase !== next.phase ||
        prev.label !== next.label ||
        prev.handsCount !== next.handsCount ||
        Math.abs(prev.fps - next.fps) >= 2;
      if (idleChange && (prev.active || now - lastEmitMsRef.current >= STEADY_POLL_MS)) {
        committedRef.current = next;
        lastEmitMsRef.current = now;
        setState(next);
      }
    };

    const unsub = tracker.channel.subscribe(handleFrame);
    handleFrame(tracker.channel.getLatestFrame());
    return unsub;
  }, [tracker.channel]);

  return state;
}

/**
 * Shared, always-on, zero-flicker "What's Registering Right Now" indicator.
 * Used across Gym (inline control bar), Sandbox (top-left floating), Defaults Hub (live strip),
 * and /motor PiP overlay so gesture registration truth is 100% identical everywhere.
 */
export function ActiveGesturePill({
  variant = "inline",
  perceptionOnly = false,
  showTelemetry = false,
  contextLabel,
  className = "",
}: ActiveGesturePillProps) {
  const tracker = useSpatialTracker();
  const live = useLiveGestureState();

  const isRunning = tracker.running;
  const dotColor = !isRunning
    ? "#64748b"
    : perceptionOnly
      ? "#34d399"
      : live.accentHex;

  const displayLabel = !isRunning
    ? "Camera off"
    : perceptionOnly
      ? "Tracking live"
      : live.label;

  const isActiveHighlight = isRunning && !perceptionOnly && live.active;
  const isGrace = isRunning && !perceptionOnly && live.phase === "grace";
  const isBlocked = isRunning && !perceptionOnly && live.phase === "blocked";

  const baseStyles =
    variant === "floating"
      ? "rounded-[4px] border px-2 py-0.5 shadow-[0_8px_22px_rgba(0,0,0,0.45)] backdrop-blur-md"
      : "rounded-[4px] border px-2 py-0.5";

  const surfaceStyles = isActiveHighlight
    ? "border-[#555555] bg-[#1d1d1d]/92 text-[#e8e8e8]"
    : isBlocked
      ? "border-amber-400/30 bg-amber-950/60 text-amber-100"
      : variant === "floating"
        ? "border-[#333333] bg-[#151515]/82 text-[#dddddd]"
        : "border-[#333333] bg-[#202020] text-[#bbbbbb]";

  const isFixedInline = variant === "inline" && !showTelemetry && !contextLabel;

  return (
    <div
      data-testid="active-gesture-pill"
      data-gesture-channel={live.channel ?? "idle"}
      data-gesture-phase={isRunning ? (perceptionOnly ? "perception" : live.phase) : "standby"}
      className={`relative inline-flex max-w-full items-center gap-2 overflow-hidden font-mono text-[10.5px] leading-tight transition-colors duration-150 ${
        isFixedInline ? "w-[164px] shrink-0" : ""
      } ${baseStyles} ${surfaceStyles} ${isGrace ? "opacity-80" : ""} ${className}`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full transition-colors duration-150 ${
          isActiveHighlight && live.phase === "approaching" ? "animate-pulse" : ""
        }`}
        style={{
          backgroundColor: dotColor,
          boxShadow: isActiveHighlight ? `0 0 10px ${dotColor}` : undefined,
        }}
      />

      {contextLabel && (
        <span className="hidden shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 font-sans text-[9.5px] font-medium text-white/70 sm:inline">
          {contextLabel}
        </span>
      )}

      <span className="min-w-0 flex-1 truncate font-semibold tabular-nums">{displayLabel}</span>

      {showTelemetry && isRunning && (
        <span className="ml-0.5 shrink-0 border-l border-white/12 pl-2 text-[9.5px] text-white/55 tabular-nums">
          {tracker.summary.fps} FPS
          {!perceptionOnly ? ` · ${live.handsCount}H` : ""}
        </span>
      )}

      {isRunning && !perceptionOnly && live.progress !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-white/10"
        >
          <span
            className="block h-full transition-[width] duration-75"
            style={{
              width: `${Math.round(live.progress * 100)}%`,
              backgroundColor: dotColor,
            }}
          />
        </span>
      )}
    </div>
  );
}
