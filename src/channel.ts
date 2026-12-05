import { createEmptySpatialFrame, type SpatialFrame } from "./protocol";
import { SpatialFieldBank } from "./runtime/field-bank";

export type SpatialFrameListener = (frame: SpatialFrame) => void;

/**
 * Zero-React-re-render mutable channel delivering 30–60 fps SpatialFrame
 * snapshots directly to canvas / WebGL / audio / robotics consumers.
 */
export interface SpatialStreamChannel {
  getLatestFrame(): SpatialFrame;
  subscribe(listener: SpatialFrameListener): () => void;
  /**
   * Runtime-agnostic binary field bank (`depth`, `normals`, `segAlpha`, `segFgr`, `flow`)
   * kept outside `SpatialFrame` JSON so GPU renderers upload raw typed arrays with zero base64.
   */
  getFieldBank?(): SpatialFieldBank;
  /**
   * Start an engine tape (src/runtime/engine-tape.ts) of the gesture engine behind this channel: every
   * line goes to `onLine` until `stop()`. Null when no engine is attached (e.g. a backend-only stream).
   */
  openEngineTape?(onLine: (line: string) => void, meta?: Record<string, unknown>): EngineTapeHandle | null;
}

/** A running engine tape, as a recorder sees it. */
export interface EngineTapeHandle {
  stop(): void;
  readonly updateCount: number;
  /** timestampMs of the latest update: equals frame.timestampMs for the frame that update produced. */
  readonly lastUpdateTimestampMs: number | null;
  /** Tape index of the latest update. */
  readonly lastUpdateIndex: number | null;
}

export type EngineTapeOpener = (onLine: (line: string) => void, meta?: Record<string, unknown>) => EngineTapeHandle | null;

export class MutableSpatialStreamChannel implements SpatialStreamChannel {
  private latest: SpatialFrame = createEmptySpatialFrame();
  private listeners = new Set<SpatialFrameListener>();
  private tapeOpener: EngineTapeOpener | null = null;
  private readonly fieldBank = new SpatialFieldBank();

  getFieldBank(): SpatialFieldBank {
    return this.fieldBank;
  }

  /** The pipeline attaches its gesture engine here so recorders can tape it. */
  setEngineTapeOpener(opener: EngineTapeOpener | null): void {
    this.tapeOpener = opener;
  }

  openEngineTape(onLine: (line: string) => void, meta?: Record<string, unknown>): EngineTapeHandle | null {
    return this.tapeOpener ? this.tapeOpener(onLine, meta) : null;
  }

  getLatestFrame(): SpatialFrame {
    return this.latest;
  }

  publish(frame: SpatialFrame): void {
    this.latest = frame;
    for (const listener of this.listeners) {
      listener(frame);
    }
  }

  reset(): void {
    this.fieldBank.clear();
    this.latest = createEmptySpatialFrame();
    for (const listener of this.listeners) {
      listener(this.latest);
    }
  }

  subscribe(listener: SpatialFrameListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listenerCount(): number {
    return this.listeners.size;
  }
}
