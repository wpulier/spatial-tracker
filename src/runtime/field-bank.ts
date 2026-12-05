/**
 * Runtime-Agnostic Binary Field Bank (`SpatialFieldBank`).
 *
 * Holds the latest raw typed-array perception fields (`depth`, `normals`, `segAlpha`, `segFgr`,
 * `flow`, `edges`, `instanceIds`) strictly OUTSIDE `SpatialFrame` JSON so `JSON.stringify(frame)`,
 * `DualSessionRecorder`, and `EngineTapeRecorder` stay tiny and byte-exact.
 *
 * Populated seamlessly by ALL runtimes through one uniform `put()` API:
 * - Hub WebSocket `?channel=fields` (`STFD/1` binary packets)
 * - Hub `POST /api/infer-bin` (`Accept: application/x-stfd` responses)
 * - Local browser WebGPU / WASM plugins (standalone deployed web apps with zero `:8770` Hub!)
 */
import type {
  BinaryFieldKind,
  DecodedStfdPacket,
  SpatialBinaryFieldEntry,
} from "./binary-field-codec";

export interface StoredBinaryFieldEntry extends SpatialBinaryFieldEntry {
  /** Monotonic version incremented per update so GPU texture banks skip redundant uploads */
  version: number;
  /** Local monotonic timestamp (ms) when this field arrived */
  updatedAtMs: number;
}

export type SpatialFieldBankListener = (entry: StoredBinaryFieldEntry) => void;

export class SpatialFieldBank {
  private entries = new Map<BinaryFieldKind, StoredBinaryFieldEntry>();
  private versions = new Map<BinaryFieldKind, number>();
  private listeners = new Set<SpatialFieldBankListener>();
  private demandListeners = new Set<(active: boolean) => void>();

  put(entry: SpatialBinaryFieldEntry, nowMs = Date.now()): StoredBinaryFieldEntry {
    const nextVersion = (this.versions.get(entry.kind) ?? 0) + 1;
    this.versions.set(entry.kind, nextVersion);
    const stored: StoredBinaryFieldEntry = {
      ...entry,
      version: nextVersion,
      updatedAtMs: nowMs,
    };
    this.entries.set(entry.kind, stored);
    for (const listener of this.listeners) {
      listener(stored);
    }
    return stored;
  }

  putMany(entries: readonly SpatialBinaryFieldEntry[], nowMs = Date.now()): void {
    for (const entry of entries) {
      this.put(entry, nowMs);
    }
  }

  putPacket(packet: DecodedStfdPacket, nowMs = Date.now()): void {
    this.putMany(packet.fields, nowMs);
  }

  get(kind: BinaryFieldKind): StoredBinaryFieldEntry | null {
    return this.entries.get(kind) ?? null;
  }

  getVersion(kind: BinaryFieldKind): number {
    return this.versions.get(kind) ?? 0;
  }

  has(kind: BinaryFieldKind): boolean {
    return this.entries.has(kind);
  }

  snapshot(): Partial<Record<BinaryFieldKind, StoredBinaryFieldEntry>> {
    const out: Partial<Record<BinaryFieldKind, StoredBinaryFieldEntry>> = {};
    for (const [k, v] of this.entries.entries()) {
      out[k] = v;
    }
    return out;
  }

  subscribe(listener: SpatialFieldBankListener): () => void {
    const wasEmpty = this.listeners.size === 0;
    this.listeners.add(listener);
    if (wasEmpty && this.listeners.size > 0) {
      for (const cb of this.demandListeners) cb(true);
    }
    return () => {
      const had = this.listeners.delete(listener);
      if (had && this.listeners.size === 0) {
        for (const cb of this.demandListeners) cb(false);
      }
    };
  }

  /** Notified whenever active field-bank demand crosses 0 <-> >=1 listeners. */
  onDemandChange(listener: (active: boolean) => void): () => void {
    this.demandListeners.add(listener);
    return () => {
      this.demandListeners.delete(listener);
    };
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
