import type { ActionChannelId, GestureConnectionPhase, SpatialHand, Vec2 } from "../protocol";

export interface ConnectionGraceStepInput {
  /** True when the gesture is currently latched / locked */
  latched: boolean;
  /** True when the biomechanical pose / hands are currently satisfied this frame */
  satisfied: boolean;
  /** Current monotonic timestamp (ms) */
  nowMs: number;
  /** Active channel governing grace duration */
  channel: ActionChannelId;
  /** True when zero hands are currently detected (unified with partial grace — NEVER stacks!) */
  zeroHands?: boolean;
  /** True for crisp intentional releases (anticipatory throw, velocity-assisted open, escape hatch) */
  forceRelease?: boolean;
}

export interface ConnectionGraceStepResult {
  /** True when the connection remains alive (either locked or gracefully coasting) */
  alive: boolean;
  /** Live lifecycle phase while alive */
  phase: GestureConnectionPhase;
  /** True ONLY on the single frame recovering from `grace -> locked` (caller emits delta = 0 & re-seeds!) */
  justRecovered: boolean;
  /** Total monotonic ms spent in grace since the first missed frame */
  graceElapsedMs: number;
}

export const CHANNEL_GRACE_MS: Record<ActionChannelId, number> = {
  zoom: 160,
  pan: 110,
  grabThrow: 110,
  select: 80,
  close: 80,
  aim: 80,
  walkDepth: 120,
};

const ZERO_HAND_MAX_COAST_MS = 180;

/**
 * Unified single-clock grace manager for locked physical gesture connections.
 *
 * Replaces fragmented per-gesture & zero-hand grace timers so partial dropout
 * (e.g. 1 hand jitter) and total 0-hand dropout share ONE monotonic `graceStartedAtMs`
 * clock and NEVER stack past the channel cap.
 */
export class ConnectionLifecycle {
  private graceStartedAtMs: number | null = null;
  private wasInGrace = false;
  private activeChannel: ActionChannelId | null = null;

  reset(): void {
    this.graceStartedAtMs = null;
    this.wasInGrace = false;
    this.activeChannel = null;
  }

  forceRelease(): void {
    this.reset();
  }

  get inGrace(): boolean {
    return this.wasInGrace;
  }

  get channel(): ActionChannelId | null {
    return this.activeChannel;
  }

  step(input: ConnectionGraceStepInput): ConnectionGraceStepResult {
    const { latched, satisfied, nowMs, channel, zeroHands = false, forceRelease = false } = input;

    if (!latched || forceRelease) {
      this.reset();
      return { alive: false, phase: "locked", justRecovered: false, graceElapsedMs: 0 };
    }

    // Switching channels clears any prior grace timer cleanly
    if (this.activeChannel !== null && this.activeChannel !== channel) {
      this.graceStartedAtMs = null;
      this.wasInGrace = false;
    }
    this.activeChannel = channel;

    if (satisfied && !zeroHands) {
      const recovered = this.wasInGrace;
      this.graceStartedAtMs = null;
      this.wasInGrace = false;
      return {
        alive: true,
        phase: "locked",
        justRecovered: recovered,
        graceElapsedMs: 0,
      };
    }

    // Start (or continue) the single unified grace clock
    if (this.graceStartedAtMs === null) {
      this.graceStartedAtMs = nowMs;
    }
    const elapsed = Math.max(0, nowMs - this.graceStartedAtMs);
    const channelCap = CHANNEL_GRACE_MS[channel] ?? 110;
    const capMs = zeroHands ? Math.min(Math.max(channelCap, 140), ZERO_HAND_MAX_COAST_MS) : channelCap;

    if (elapsed <= capMs) {
      this.wasInGrace = true;
      return {
        alive: true,
        phase: "grace",
        justRecovered: false,
        graceElapsedMs: elapsed,
      };
    }

    // Grace expired -> cleanly release
    this.reset();
    return { alive: false, phase: "locked", justRecovered: false, graceElapsedMs: elapsed };
  }
}

interface TrackedSlot {
  pos: Vec2;
  handedness: SpatialHand["handedness"];
  lastSeenMs: number;
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Persistent 2-slot spatial identity matcher for incoming detector hands.
 * Prevents MediaPipe / Apple Vision array-order swaps from crossing hand history,
 * spiking `pinchClosingVel`, or breaking active 1-hand drags / 2-hand zoom endpoints.
 */
export class HandSlotTracker {
  private slots: [TrackedSlot | null, TrackedSlot | null] = [null, null];

  reset(): void {
    this.slots = [null, null];
  }

  /**
   * Returns hands ordered persistently into `[slot0, slot1]` slots (only present hands included),
   * along with their assigned persistent slot index (`0 | 1`).
   */
  match(
    hands: readonly SpatialHand[],
    nowMs: number,
  ): Array<{ hand: SpatialHand; slot: 0 | 1 }> {
    const staleMs = 450;
    if (this.slots[0] && nowMs - this.slots[0].lastSeenMs > staleMs) this.slots[0] = null;
    if (this.slots[1] && nowMs - this.slots[1].lastSeenMs > staleMs) this.slots[1] = null;

    const incoming = hands.slice(0, 2);
    if (incoming.length === 0) return [];

    const cost = (h: SpatialHand, slot: TrackedSlot | null): number => {
      if (!slot) return 0.55;
      const d = dist2(h.palmCenter, slot.pos);
      const handPenalty =
        h.handedness !== "Unknown" &&
        slot.handedness !== "Unknown" &&
        h.handedness !== slot.handedness
          ? 0.14
          : 0;
      return d + handPenalty;
    };

    if (incoming.length === 1) {
      const h = incoming[0];
      const s0 = this.slots[0];
      const s1 = this.slots[1];
      let chosen: 0 | 1 = 0;
      if (s0 && s1) {
        chosen = cost(h, s1) + 0.02 < cost(h, s0) ? 1 : 0;
      } else if (!s0 && s1) {
        chosen = cost(h, s1) < 0.35 ? 1 : 0;
      } else {
        chosen = 0;
      }
      this.slots[chosen] = {
        pos: { x: h.palmCenter.x, y: h.palmCenter.y },
        handedness: h.handedness,
        lastSeenMs: nowMs,
      };
      return [{ hand: h, slot: chosen }];
    }

    // 2 incoming hands: compare direct assignment (0->0, 1->1) vs swapped (0->1, 1->0)
    const [h0, h1] = incoming;
    const directCost = cost(h0, this.slots[0]) + cost(h1, this.slots[1]);
    const swapCost = cost(h0, this.slots[1]) + cost(h1, this.slots[0]);

    const useSwap =
      (this.slots[0] !== null || this.slots[1] !== null) && swapCost + 0.015 < directCost;

    const slot0Hand = useSwap ? h1 : h0;
    const slot1Hand = useSwap ? h0 : h1;
    this.slots[0] = {
      pos: { x: slot0Hand.palmCenter.x, y: slot0Hand.palmCenter.y },
      handedness: slot0Hand.handedness,
      lastSeenMs: nowMs,
    };
    this.slots[1] = {
      pos: { x: slot1Hand.palmCenter.x, y: slot1Hand.palmCenter.y },
      handedness: slot1Hand.handedness,
      lastSeenMs: nowMs,
    };
    return [
      { hand: slot0Hand, slot: 0 },
      { hand: slot1Hand, slot: 1 },
    ];
  }
}
