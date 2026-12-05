/**
 * Binary GPU Field Wire Codec (`STFD/1`) — symmetric TypeScript counterpart to `service/router/field_codec.py`.
 *
 * Wire layout (big-endian):
 *   [4B magic "STFD"][4B headerLen uint32][4B payloadLen uint32][UTF-8 JSON header][8-byte-aligned raw planes]
 */

export const STFD_MAGIC = "STFD";
export const STFD_MIME = "application/x-stfd";
const PREFIX_BYTES = 12;

export type BinaryFieldKind =
  | "depth"
  | "normals"
  | "segAlpha"
  | "segFgr"
  | "flow"
  | "edges"
  | "instanceIds";

export type BinaryFieldFormat = "r8" | "r16u" | "r16f" | "rg16f" | "rgb8" | "rgba8";

export interface BinaryFieldDescriptor {
  kind: BinaryFieldKind;
  width: number;
  height: number;
  format: BinaryFieldFormat;
  offset: number;
  byteLength: number;
  sourceFrameId?: number;
  captureTsMs?: number;
  engineId?: string;
  meta?: Record<string, number | string | boolean | null>;
}

export interface SpatialBinaryFieldEntry {
  kind: BinaryFieldKind;
  width: number;
  height: number;
  format: BinaryFieldFormat;
  /** Raw typed array ready for zero-copy `gl.texImage2D` / `THREE.DataTexture` upload */
  data: Uint8Array | Uint16Array;
  sourceFrameId?: number;
  captureTsMs?: number;
  engineId?: string;
  meta?: Record<string, number | string | boolean | null>;
}

export interface StfdPacketHeader {
  v: 1;
  frameSeq: number;
  sourceFrameId: number;
  captureTsMs: number;
  /** Populated on `POST /api/infer-bin` (`Accept: application/x-stfd`) responses */
  patch?: Record<string, unknown>;
  fields: BinaryFieldDescriptor[];
}

export interface DecodedStfdPacket {
  header: StfdPacketHeader;
  fields: SpatialBinaryFieldEntry[];
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

function is16BitFormat(format: BinaryFieldFormat): boolean {
  return format === "r16u" || format === "r16f" || format === "rg16f";
}

function toUint8View(data: Uint8Array | Uint16Array): Uint8Array {
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Encodes typed field entries (and optional JSON `patch`) into an `STFD/1` ArrayBuffer.
 */
export function encodeStfdPacket(
  fields: readonly SpatialBinaryFieldEntry[],
  opts?: {
    frameSeq?: number;
    sourceFrameId?: number;
    captureTsMs?: number;
    patch?: Record<string, unknown>;
  },
): ArrayBuffer {
  const descriptors: BinaryFieldDescriptor[] = [];
  const chunks: Uint8Array[] = [];
  let cursor = 0;

  for (const f of fields) {
    const raw = toUint8View(f.data);
    const aligned = align8(cursor);
    if (aligned > cursor) {
      chunks.push(new Uint8Array(aligned - cursor));
      cursor = aligned;
    }
    descriptors.push({
      kind: f.kind,
      width: f.width,
      height: f.height,
      format: f.format,
      offset: cursor,
      byteLength: raw.byteLength,
      ...(f.sourceFrameId !== undefined ? { sourceFrameId: f.sourceFrameId } : {}),
      ...(f.captureTsMs !== undefined ? { captureTsMs: f.captureTsMs } : {}),
      ...(f.engineId !== undefined ? { engineId: f.engineId } : {}),
      ...(f.meta !== undefined ? { meta: f.meta } : {}),
    });
    chunks.push(raw);
    cursor += raw.byteLength;
  }

  const headerObj: StfdPacketHeader = {
    v: 1,
    frameSeq: opts?.frameSeq ?? 0,
    sourceFrameId: opts?.sourceFrameId ?? 0,
    captureTsMs: opts?.captureTsMs ?? 0,
    ...(opts?.patch ? { patch: opts.patch } : {}),
    fields: descriptors,
  };

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(JSON.stringify(headerObj));
  const totalBytes = PREFIX_BYTES + headerBytes.byteLength + cursor;
  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);

  // Magic "STFD"
  bytes[0] = 0x53; // S
  bytes[1] = 0x54; // T
  bytes[2] = 0x46; // F
  bytes[3] = 0x44; // D
  view.setUint32(4, headerBytes.byteLength, false);
  view.setUint32(8, cursor, false);
  bytes.set(headerBytes, PREFIX_BYTES);

  let writeOff = PREFIX_BYTES + headerBytes.byteLength;
  for (const chunk of chunks) {
    bytes.set(chunk, writeOff);
    writeOff += chunk.byteLength;
  }

  return out;
}

/**
 * Decodes an `STFD/1` ArrayBuffer or Uint8Array into its header + typed binary field entries.
 */
export function decodeStfdPacket(input: ArrayBuffer | Uint8Array): DecodedStfdPacket {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < PREFIX_BYTES) {
    throw new Error(`STFD packet too short (${bytes.byteLength} bytes)`);
  }
  if (
    bytes[0] !== 0x53 ||
    bytes[1] !== 0x54 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x44
  ) {
    throw new Error("Invalid STFD magic bytes");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(4, false);
  const payloadLen = view.getUint32(8, false);
  const expected = PREFIX_BYTES + headerLen + payloadLen;
  if (headerLen === 0 || bytes.byteLength !== expected) {
    throw new Error(`STFD length mismatch: expected ${expected}, got ${bytes.byteLength}`);
  }

  const headerSlice = bytes.subarray(PREFIX_BYTES, PREFIX_BYTES + headerLen);
  const header = JSON.parse(new TextDecoder("utf-8").decode(headerSlice)) as StfdPacketHeader;
  const payloadBase = PREFIX_BYTES + headerLen;

  const fields: SpatialBinaryFieldEntry[] = [];
  for (const desc of header.fields ?? []) {
    if (desc.offset < 0 || desc.byteLength < 0 || desc.offset + desc.byteLength > payloadLen) {
      throw new Error(`STFD field "${desc.kind}" out of bounds`);
    }
    const byteStart = bytes.byteOffset + payloadBase + desc.offset;
    let data: Uint8Array | Uint16Array;
    if (is16BitFormat(desc.format)) {
      if (byteStart % 2 === 0 && desc.byteLength % 2 === 0) {
        data = new Uint16Array(bytes.buffer, byteStart, desc.byteLength / 2);
      } else {
        // Safely copy into an aligned buffer if underlying slice is oddly aligned
        const copy = new Uint8Array(desc.byteLength);
        copy.set(bytes.subarray(payloadBase + desc.offset, payloadBase + desc.offset + desc.byteLength));
        data = new Uint16Array(copy.buffer, 0, Math.floor(copy.byteLength / 2));
      }
    } else {
      data = bytes.subarray(payloadBase + desc.offset, payloadBase + desc.offset + desc.byteLength);
    }
    fields.push({
      kind: desc.kind,
      width: desc.width,
      height: desc.height,
      format: desc.format,
      data,
      sourceFrameId: desc.sourceFrameId ?? header.sourceFrameId,
      captureTsMs: desc.captureTsMs ?? header.captureTsMs,
      engineId: desc.engineId,
      meta: desc.meta,
    });
  }

  return { header, fields };
}
