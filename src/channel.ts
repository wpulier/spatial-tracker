import { createEmptySpatialFrame, type SpatialFrame } from "./protocol";

export type SpatialFrameListener = (frame: SpatialFrame) => void;

/**
 * Zero-React-re-render mutable channel delivering 30–60 fps SpatialFrame
 * snapshots directly to canvas / WebGL / audio / robotics consumers.
 */
export interface SpatialStreamChannel {
  getLatestFrame(): SpatialFrame;
  subscribe(listener: SpatialFrameListener): () => void;
}

export class MutableSpatialStreamChannel implements SpatialStreamChannel {
  private latest: SpatialFrame = createEmptySpatialFrame();
  private listeners = new Set<SpatialFrameListener>();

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
