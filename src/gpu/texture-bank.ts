/**
 * `SpatialTextureBank` — Version-gated WebGL2 texture uploader fed by `SpatialFieldBank`
 * (with transparent fallback to legacy `SpatialFrame` base64 grids).
 *
 * Critical WebGL2 invariants enforced here:
 * 1. `r16u` integer depth textures strictly use `gl.R16UI` + `gl.RED_INTEGER` + `gl.UNSIGNED_SHORT`
 *    with `gl.NEAREST` filtering (never `gl.LINEAR`, which makes WebGL2 integer textures incomplete).
 * 2. Every upload saves & restores `gl.UNPACK_ALIGNMENT` (and `gl.UNPACK_FLIP_Y_WEBGL` for video)
 *    so host GL state is never corrupted.
 * 3. Pure `fieldEntryToDataTextureParams()` adapter lets Three.js stages bind `SpatialFieldBank`
 *    entries via `THREE.DataTexture` without sharing raw GL state across Three's internal cache.
 */

import type { SpatialFrame } from "../protocol";
import type {
  BinaryFieldFormat,
  BinaryFieldKind,
  SpatialBinaryFieldEntry,
} from "../runtime/binary-field-codec";
import type { SpatialFieldBank } from "../runtime/field-bank";

export type TextureBankSlot =
  | "camera"
  | "cleanPlate"
  | BinaryFieldKind;

export interface TextureSlotState {
  texture: WebGLTexture;
  width: number;
  height: number;
  format: BinaryFieldFormat | "video-rgba8";
  isInteger: boolean;
  version: number;
  fallbackKey: string | null;
  sourceFrameId?: number;
  engineId?: string;
  meta?: Record<string, number | string | boolean | null>;
}

/**
 * Framework-agnostic parameters ready for constructing or updating a `THREE.DataTexture`
 * (zero Three.js import inside `@spatial-tracker/sdk/gpu`).
 */
export interface ExternalDataTextureParams {
  width: number;
  height: number;
  data: Uint8Array | Uint16Array;
  format: BinaryFieldFormat;
  channels: 1 | 2 | 3 | 4;
  isInteger: boolean;
  isHalfFloat: boolean;
  /** True when the consumer MUST use NearestFilter (e.g. `r16u`, `instanceIds`) */
  requiresNearestFilter: boolean;
  unpackAlignment: 1 | 2 | 4;
  /** Optional RGBA8 expanded view for renderers whose RGB8 DataTexture support is deprecated (Three r152+) */
  toRgba8?: () => Uint8Array;
}

export function fieldEntryToDataTextureParams(
  entry: SpatialBinaryFieldEntry,
): ExternalDataTextureParams {
  const { width, height, format, data, kind } = entry;
  const isInteger = format === "r16u";
  const isHalfFloat = format === "r16f" || format === "rg16f";
  const requiresNearestFilter = isInteger || kind === "instanceIds";
  const channels: 1 | 2 | 3 | 4 =
    format === "rgba8"
      ? 4
      : format === "rgb8"
        ? 3
        : format === "rg16f"
          ? 2
          : 1;
  const unpackAlignment: 1 | 2 | 4 =
    format === "rgba8"
      ? 4
      : format === "r16u" || format === "r16f" || format === "rg16f"
        ? 2
        : 1;

  const toRgba8 =
    format === "rgb8" || format === "r8"
      ? (): Uint8Array => {
          const px = width * height;
          const out = new Uint8Array(px * 4);
          const src = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          if (format === "rgb8") {
            for (let i = 0; i < px; i++) {
              const s = i * 3;
              const d = i * 4;
              out[d] = src[s] ?? 0;
              out[d + 1] = src[s + 1] ?? 0;
              out[d + 2] = src[s + 2] ?? 0;
              out[d + 3] = 255;
            }
          } else {
            for (let i = 0; i < px; i++) {
              const v = src[i] ?? 0;
              const d = i * 4;
              out[d] = v;
              out[d + 1] = v;
              out[d + 2] = v;
              out[d + 3] = 255;
            }
          }
          return out;
        }
      : undefined;

  return {
    width,
    height,
    data,
    format,
    channels,
    isInteger,
    isHalfFloat,
    requiresNearestFilter,
    unpackAlignment,
    toRgba8,
  };
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Node / test fallback
  const buf = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer?.from(
    b64,
    "base64",
  );
  return buf ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(0);
}

function float32ToFloat16Bits(val: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const bits = u32[0];
  const sign = (bits >>> 16) & 0x8000;
  let exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let frac = (bits >>> 13) & 0x03ff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    frac = (frac | 0x0400) >>> (1 - exp);
    return sign | frac;
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | frac;
}

interface GlFormatSpec {
  internalFormat: number;
  glFormat: number;
  glType: number;
  filter: number;
  unpackAlignment: 1 | 2 | 4;
  isInteger: boolean;
}

function resolveGlFormatSpec(
  gl: WebGL2RenderingContext,
  format: BinaryFieldFormat,
  kind: BinaryFieldKind,
): GlFormatSpec {
  switch (format) {
    case "r16u":
      // CRITICAL: WebGL2 integer textures MUST use gl.NEAREST (gl.LINEAR makes them incomplete/black!)
      return {
        internalFormat: gl.R16UI,
        glFormat: gl.RED_INTEGER,
        glType: gl.UNSIGNED_SHORT,
        filter: gl.NEAREST,
        unpackAlignment: 2,
        isInteger: true,
      };
    case "r16f":
      return {
        internalFormat: gl.R16F,
        glFormat: gl.RED,
        glType: gl.HALF_FLOAT,
        filter: gl.LINEAR,
        unpackAlignment: 2,
        isInteger: false,
      };
    case "rg16f":
      return {
        internalFormat: gl.RG16F,
        glFormat: gl.RG,
        glType: gl.HALF_FLOAT,
        filter: gl.LINEAR,
        unpackAlignment: 2,
        isInteger: false,
      };
    case "rgb8":
      return {
        internalFormat: gl.RGB8,
        glFormat: gl.RGB,
        glType: gl.UNSIGNED_BYTE,
        filter: gl.LINEAR,
        unpackAlignment: 1,
        isInteger: false,
      };
    case "rgba8":
      return {
        internalFormat: gl.RGBA8,
        glFormat: gl.RGBA,
        glType: gl.UNSIGNED_BYTE,
        filter: gl.LINEAR,
        unpackAlignment: 4,
        isInteger: false,
      };
    case "r8":
    default:
      return {
        internalFormat: gl.R8,
        glFormat: gl.RED,
        glType: gl.UNSIGNED_BYTE,
        filter: kind === "instanceIds" ? gl.NEAREST : gl.LINEAR,
        unpackAlignment: 1,
        isInteger: false,
      };
  }
}

const BINARY_FIELD_KINDS: readonly BinaryFieldKind[] = [
  "depth",
  "normals",
  "segAlpha",
  "segFgr",
  "flow",
  "edges",
  "instanceIds",
];

export class SpatialTextureBank {
  private readonly gl: WebGL2RenderingContext;
  private readonly slots = new Map<TextureBankSlot, TextureSlotState>();
  private fallbackDepth16Tex: WebGLTexture | null = null;
  private fallbackZeroTex: WebGLTexture | null = null;
  private disposed = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
  }

  /** Returns the current GPU state for a texture slot, if uploaded. */
  get(slot: TextureBankSlot): TextureSlotState | null {
    return this.slots.get(slot) ?? null;
  }

  /** Ensures a valid 1x1 dummy `usampler2D` (`R16UI` + `NEAREST`) exists for unbound integer slots. */
  getFallbackDepth16Texture(): WebGLTexture {
    if (this.fallbackDepth16Tex) return this.fallbackDepth16Tex;
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("SpatialTextureBank: failed to create fallback R16UI texture");
    const prevAlign = (gl.getParameter(gl.UNPACK_ALIGNMENT) as number) || 4;
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R16UI,
        1,
        1,
        0,
        gl.RED_INTEGER,
        gl.UNSIGNED_SHORT,
        new Uint16Array([32768]),
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
    }
    this.fallbackDepth16Tex = tex;
    return tex;
  }

  /** Ensures a valid 1x1 RGBA8 black/transparent fallback texture exists for unbound sampler2D slots. */
  getFallbackZeroTexture(): WebGLTexture {
    if (this.fallbackZeroTex) return this.fallbackZeroTex;
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("SpatialTextureBank: failed to create fallback RGBA8 texture");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]),
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.fallbackZeroTex = tex;
    return tex;
  }

  /**
   * Uploads a live video / ImageBitmap / VideoFrame / Canvas source into `"camera"` or `"cleanPlate"`.
   * Saves and restores `UNPACK_FLIP_Y_WEBGL` and `UNPACK_ALIGNMENT`.
   */
  uploadVideoSource(
    slot: "camera" | "cleanPlate",
    source: TexImageSource,
    width: number,
    height: number,
  ): TextureSlotState | null {
    if (this.disposed || width <= 0 || height <= 0) return null;
    const gl = this.gl;
    let state = this.slots.get(slot);
    if (!state) {
      const tex = gl.createTexture();
      if (!tex) return null;
      state = {
        texture: tex,
        width: 0,
        height: 0,
        format: "video-rgba8",
        isInteger: false,
        version: 0,
        fallbackKey: null,
      };
      this.slots.set(slot, state);
    }

    const prevFlip = Boolean(gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL));
    const prevAlign = (gl.getParameter(gl.UNPACK_ALIGNMENT) as number) || 4;
    try {
      gl.bindTexture(gl.TEXTURE_2D, state.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.bindTexture(gl.TEXTURE_2D, null);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlip ? 1 : 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
    }
    state.width = width;
    state.height = height;
    state.version += 1;
    return state;
  }

  /**
   * Uploads a single `SpatialBinaryFieldEntry` directly to WebGL2.
   * Skips upload if `(version > 0)` matches the already-uploaded slot version.
   */
  uploadFieldEntry(
    entry: SpatialBinaryFieldEntry,
    version = -1,
    fallbackKey: string | null = null,
  ): boolean {
    if (this.disposed || entry.width <= 0 || entry.height <= 0) return false;
    const gl = this.gl;
    let state = this.slots.get(entry.kind);

    if (state && version > 0 && state.version === version && state.format === entry.format) {
      return false;
    }
    if (state && fallbackKey !== null && state.fallbackKey === fallbackKey && version <= 0) {
      return false;
    }

    const spec = resolveGlFormatSpec(gl, entry.format, entry.kind);
    const needAlloc =
      !state ||
      state.width !== entry.width ||
      state.height !== entry.height ||
      state.format !== entry.format;

    if (!state) {
      const tex = gl.createTexture();
      if (!tex) return false;
      state = {
        texture: tex,
        width: 0,
        height: 0,
        format: entry.format,
        isInteger: spec.isInteger,
        version: 0,
        fallbackKey: null,
      };
      this.slots.set(entry.kind, state);
    }

    const uploadView: ArrayBufferView =
      spec.glType === gl.UNSIGNED_SHORT || spec.glType === gl.HALF_FLOAT
        ? entry.data instanceof Uint16Array
          ? entry.data
          : new Uint16Array(
              entry.data.buffer,
              entry.data.byteOffset,
              Math.floor(entry.data.byteLength / 2),
            )
        : entry.data instanceof Uint8Array
          ? entry.data
          : new Uint8Array(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);

    const prevAlign = (gl.getParameter(gl.UNPACK_ALIGNMENT) as number) || 4;
    try {
      gl.bindTexture(gl.TEXTURE_2D, state.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, spec.unpackAlignment);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, spec.filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, spec.filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      if (needAlloc) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          spec.internalFormat,
          entry.width,
          entry.height,
          0,
          spec.glFormat,
          spec.glType,
          uploadView,
        );
      } else {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          entry.width,
          entry.height,
          spec.glFormat,
          spec.glType,
          uploadView,
        );
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
    }

    state.width = entry.width;
    state.height = entry.height;
    state.format = entry.format;
    state.isInteger = spec.isInteger;
    state.version = version > 0 ? version : state.version + 1;
    state.fallbackKey = fallbackKey;
    state.sourceFrameId = entry.sourceFrameId;
    state.engineId = entry.engineId;
    state.meta = entry.meta;
    return true;
  }

  /**
   * Synchronizes all dirty binary fields from `SpatialFieldBank`, and transparently falls back
   * to legacy `SpatialFrame` base64 grids for any missing slot when `fallbackFrame` is supplied.
   * Returns the list of slots actually uploaded on this call.
   */
  syncFromFieldBank(
    bank: SpatialFieldBank | null | undefined,
    fallbackFrame?: SpatialFrame | null,
  ): BinaryFieldKind[] {
    if (this.disposed) return [];
    const uploaded: BinaryFieldKind[] = [];
    const populatedByBank = new Set<BinaryFieldKind>();

    if (bank) {
      for (const kind of BINARY_FIELD_KINDS) {
        const stored = bank.get(kind);
        if (!stored) continue;
        populatedByBank.add(kind);
        if (this.uploadFieldEntry(stored, stored.version, null)) {
          uploaded.push(kind);
        }
      }
    }

    if (!fallbackFrame) return uploaded;

    // Fallback 1: Legacy depth base64 (8-bit r8)
    if (!populatedByBank.has("depth") && fallbackFrame.depth?.gridBase64) {
      const d = fallbackFrame.depth;
      const key = `${d.width}x${d.height}:${d.gridBase64.slice(0, 32)}:${d.gridBase64.length}`;
      const cur = this.slots.get("depth");
      if (!cur || cur.fallbackKey !== key) {
        const bytes = decodeBase64ToUint8(d.gridBase64);
        if (bytes.length >= d.width * d.height) {
          const ok = this.uploadFieldEntry(
            {
              kind: "depth",
              width: d.width,
              height: d.height,
              format: "r8",
              data: bytes.subarray(0, d.width * d.height),
              engineId: d.engineId,
              meta: {
                mode: d.mode,
                nearM: d.nearM ?? null,
                farM: d.farM ?? null,
                subjectDepthNorm: d.subjectDepthNorm,
              },
            },
            0,
            key,
          );
          if (ok) uploaded.push("depth");
        }
      }
    }

    // Fallback 2: Legacy normals base64 (rgb8)
    if (!populatedByBank.has("normals") && fallbackFrame.normals?.rgbBase64) {
      const n = fallbackFrame.normals;
      const key = `${n.width}x${n.height}:${n.rgbBase64.slice(0, 32)}:${n.rgbBase64.length}`;
      const cur = this.slots.get("normals");
      if (!cur || cur.fallbackKey !== key) {
        const bytes = decodeBase64ToUint8(n.rgbBase64);
        if (bytes.length >= n.width * n.height * 3) {
          const ok = this.uploadFieldEntry(
            {
              kind: "normals",
              width: n.width,
              height: n.height,
              format: "rgb8",
              data: bytes.subarray(0, n.width * n.height * 3),
              engineId: n.engineId,
            },
            0,
            key,
          );
          if (ok) uploaded.push("normals");
        }
      }
    }

    // Fallback 3: Legacy segmentation alpha base64 (r8)
    if (!populatedByBank.has("segAlpha") && fallbackFrame.segmentation?.gridBase64) {
      const s = fallbackFrame.segmentation;
      const key = `${s.width}x${s.height}:${s.gridBase64.slice(0, 32)}:${s.gridBase64.length}`;
      const cur = this.slots.get("segAlpha");
      if (!cur || cur.fallbackKey !== key) {
        const bytes = decodeBase64ToUint8(s.gridBase64);
        if (bytes.length >= s.width * s.height) {
          const ok = this.uploadFieldEntry(
            {
              kind: "segAlpha",
              width: s.width,
              height: s.height,
              format: "r8",
              data: bytes.subarray(0, s.width * s.height),
              engineId: s.engineId,
            },
            0,
            key,
          );
          if (ok) uploaded.push("segAlpha");
        }
      }
    }

    // Fallback 4: Legacy coarse 16x9 motionFlow vectors -> rg16f texture
    const mf = fallbackFrame.motionFlow;
    if (
      !populatedByBank.has("flow") &&
      mf &&
      Array.isArray(mf.vectors) &&
      typeof mf.gridCols === "number" &&
      mf.gridCols > 0 &&
      typeof mf.gridRows === "number" &&
      mf.gridRows > 0
    ) {
      const cols = mf.gridCols;
      const rows = mf.gridRows;
      const vecs = mf.vectors;
      const key = `${cols}x${rows}:${fallbackFrame.timestampMs}`;
      const cur = this.slots.get("flow");
      if (!cur || cur.fallbackKey !== key) {
        const count = cols * rows;
        const halfs = new Uint16Array(count * 2);
        for (let i = 0; i < count && i < vecs.length; i++) {
          halfs[i * 2] = float32ToFloat16Bits(vecs[i].vx);
          halfs[i * 2 + 1] = float32ToFloat16Bits(vecs[i].vy);
        }
        const ok = this.uploadFieldEntry(
          {
            kind: "flow",
            width: cols,
            height: rows,
            format: "rg16f",
            data: halfs,
            engineId: mf.engineId,
          },
          0,
          key,
        );
        if (ok) uploaded.push("flow");
      }
    }

    return uploaded;
  }

  /** Releases all WebGL textures owned by this bank. Safe to call multiple times. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const slot of this.slots.values()) {
      gl.deleteTexture(slot.texture);
    }
    this.slots.clear();
    if (this.fallbackDepth16Tex) {
      gl.deleteTexture(this.fallbackDepth16Tex);
      this.fallbackDepth16Tex = null;
    }
    if (this.fallbackZeroTex) {
      gl.deleteTexture(this.fallbackZeroTex);
      this.fallbackZeroTex = null;
    }
  }
}
