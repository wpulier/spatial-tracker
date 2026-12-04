import { describe, expect, it } from "vitest";
import type { SpatialFrame } from "../protocol";
import { SpatialFieldBank } from "../runtime/field-bank";
import {
  buildInitialParticleState,
  buildOrbitMvpMatrix,
  buildReliefGridGeometry,
  computeRelativeDepthAnchor,
  fieldEntryToDataTextureParams,
  SAMPLE_DEPTH16_GLSL,
  SpatialTextureBank,
} from "../gpu";

interface MockGlCallLog {
  texParams: Array<{ pname: number; param: number }>;
  pixelStore: Array<{ pname: number; param: number }>;
  texImage2DCalls: Array<{
    internalFormat: number;
    width: number;
    height: number;
    format: number;
    type: number;
  }>;
  texSubImage2DCalls: Array<{
    width: number;
    height: number;
    format: number;
    type: number;
  }>;
  createdTextures: object[];
  deletedTextures: object[];
}

function createMockWebGL2(initialUnpackAlignment = 4): {
  gl: WebGL2RenderingContext;
  log: MockGlCallLog;
  getUnpackAlignment: () => number;
} {
  let unpackAlignment = initialUnpackAlignment;
  let unpackFlipY = 0;
  const log: MockGlCallLog = {
    texParams: [],
    pixelStore: [],
    texImage2DCalls: [],
    texSubImage2DCalls: [],
    createdTextures: [],
    deletedTextures: [],
  };

  const constants = {
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    R8: 0x8229,
    RED: 0x1903,
    R16UI: 0x8234,
    RED_INTEGER: 0x8d94,
    R16F: 0x822d,
    RG16F: 0x822f,
    RG: 0x8227,
    RGB8: 0x8051,
    RGB: 0x1907,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    HALF_FLOAT: 0x140b,
  };

  const gl = {
    ...constants,
    createTexture: () => {
      const t = { id: log.createdTextures.length + 1 };
      log.createdTextures.push(t);
      return t as unknown as WebGLTexture;
    },
    deleteTexture: (tex: WebGLTexture | null) => {
      if (tex) log.deletedTextures.push(tex);
    },
    bindTexture: () => {},
    getParameter: (pname: number) => {
      if (pname === constants.UNPACK_ALIGNMENT) return unpackAlignment;
      if (pname === constants.UNPACK_FLIP_Y_WEBGL) return unpackFlipY;
      return 0;
    },
    pixelStorei: (pname: number, param: number) => {
      log.pixelStore.push({ pname, param });
      if (pname === constants.UNPACK_ALIGNMENT) unpackAlignment = param;
      if (pname === constants.UNPACK_FLIP_Y_WEBGL) unpackFlipY = param;
    },
    texParameteri: (_target: number, pname: number, param: number) => {
      log.texParams.push({ pname, param });
    },
    texImage2D: (
      _target: number,
      _level: number,
      internalFormat: number,
      width: number,
      height: number,
      _border: number,
      format: number,
      type: number,
    ) => {
      log.texImage2DCalls.push({ internalFormat, width, height, format, type });
    },
    texSubImage2D: (
      _target: number,
      _level: number,
      _xoffset: number,
      _yoffset: number,
      width: number,
      height: number,
      format: number,
      type: number,
    ) => {
      log.texSubImage2DCalls.push({ width, height, format, type });
    },
  } as unknown as WebGL2RenderingContext;

  return { gl, log, getUnpackAlignment: () => unpackAlignment };
}

describe("Phase 3a: SpatialTextureBank & Headless GPU Primitives", () => {
  it("uploads r16u depth with R16UI + RED_INTEGER + gl.NEAREST and saves/restores UNPACK_ALIGNMENT", () => {
    const { gl, log, getUnpackAlignment } = createMockWebGL2(4);
    const bank = new SpatialFieldBank();
    const texBank = new SpatialTextureBank(gl);

    const depthData = new Uint16Array(256 * 144).fill(32768);
    bank.put({
      kind: "depth",
      width: 256,
      height: 144,
      format: "r16u",
      data: depthData,
      sourceFrameId: 10,
      engineId: "backend:da2-coreml",
    });

    const rgbNormals = new Uint8Array(256 * 144 * 3).fill(128);
    bank.put({
      kind: "normals",
      width: 256,
      height: 144,
      format: "rgb8",
      data: rgbNormals,
      sourceFrameId: 10,
    });

    const uploaded1 = texBank.syncFromFieldBank(bank);
    expect(uploaded1).toEqual(["depth", "normals"]);
    // UNPACK_ALIGNMENT MUST be restored to original 4 after rgb8 (1) and r16u (2)!
    expect(getUnpackAlignment()).toBe(4);

    // Check R16UI + RED_INTEGER + UNSIGNED_SHORT + gl.NEAREST
    const depthUpload = log.texImage2DCalls[0];
    expect(depthUpload.internalFormat).toBe(gl.R16UI);
    expect(depthUpload.format).toBe(gl.RED_INTEGER);
    expect(depthUpload.type).toBe(gl.UNSIGNED_SHORT);
    expect(depthUpload.width).toBe(256);
    expect(depthUpload.height).toBe(144);
    // First two filter params belong to depth slot -> MUST be gl.NEAREST!
    expect(log.texParams[0]).toEqual({ pname: gl.TEXTURE_MIN_FILTER, param: gl.NEAREST });
    expect(log.texParams[1]).toEqual({ pname: gl.TEXTURE_MAG_FILTER, param: gl.NEAREST });
    expect(texBank.get("depth")?.isInteger).toBe(true);

    // Version-gated upload skipping: syncing unchanged bank performs ZERO GPU uploads
    const prevImgCount = log.texImage2DCalls.length;
    const prevSubCount = log.texSubImage2DCalls.length;
    const uploaded2 = texBank.syncFromFieldBank(bank);
    expect(uploaded2).toEqual([]);
    expect(log.texImage2DCalls.length).toBe(prevImgCount);
    expect(log.texSubImage2DCalls.length).toBe(prevSubCount);

    // Updating depth with same dims reuses texture via texSubImage2D (zero reallocation!)
    bank.put({
      kind: "depth",
      width: 256,
      height: 144,
      format: "r16u",
      data: new Uint16Array(256 * 144).fill(45000),
      sourceFrameId: 11,
    });
    const uploaded3 = texBank.syncFromFieldBank(bank);
    expect(uploaded3).toEqual(["depth"]);
    expect(log.texImage2DCalls.length).toBe(prevImgCount);
    expect(log.texSubImage2DCalls.length).toBe(prevSubCount + 1);
    expect(getUnpackAlignment()).toBe(4);

    // Fallback textures and clean dispose()
    texBank.getFallbackDepth16Texture();
    texBank.getFallbackZeroTexture();
    expect(getUnpackAlignment()).toBe(4);
    texBank.dispose();
    expect(log.deletedTextures.length).toBe(log.createdTextures.length);
  });

  it("falls back transparently to legacy SpatialFrame base64 grids when SpatialFieldBank is empty", () => {
    const { gl, log } = createMockWebGL2(4);
    const bank = new SpatialFieldBank();
    const texBank = new SpatialTextureBank(gl);

    const depthGrid = Buffer.from(new Uint8Array(8 * 6).fill(180)).toString("base64");
    const segGrid = Buffer.from(new Uint8Array(8 * 6).fill(255)).toString("base64");
    const frame = {
      timestampMs: 1000,
      depth: { width: 8, height: 6, gridBase64: depthGrid, mode: "relative", subjectDepthNorm: 0.7 },
      segmentation: { width: 8, height: 6, gridBase64: segGrid, coverage: 0.5 },
    } as unknown as SpatialFrame;

    const uploaded1 = texBank.syncFromFieldBank(bank, frame);
    expect(uploaded1).toEqual(["depth", "segAlpha"]);
    expect(texBank.get("depth")?.format).toBe("r8");
    expect(texBank.get("depth")?.isInteger).toBe(false);

    // Same frame again should be memoized (zero redundant base64 decode / GPU upload)
    const countBefore = log.texImage2DCalls.length + log.texSubImage2DCalls.length;
    const uploaded2 = texBank.syncFromFieldBank(bank, frame);
    expect(uploaded2).toEqual([]);
    expect(log.texImage2DCalls.length + log.texSubImage2DCalls.length).toBe(countBefore);
    texBank.dispose();
  });

  it("produces Three.js-compatible DataTexture params via fieldEntryToDataTextureParams without importing Three", () => {
    const rgb = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const params = fieldEntryToDataTextureParams({
      kind: "normals",
      width: 2,
      height: 1,
      format: "rgb8",
      data: rgb,
    });
    expect(params.channels).toBe(3);
    expect(params.unpackAlignment).toBe(1);
    expect(params.requiresNearestFilter).toBe(false);
    expect(Array.from(params.toRgba8!())).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);

    const depthParams = fieldEntryToDataTextureParams({
      kind: "depth",
      width: 4,
      height: 4,
      format: "r16u",
      data: new Uint16Array(16),
    });
    expect(depthParams.isInteger).toBe(true);
    expect(depthParams.requiresNearestFilter).toBe(true);
    expect(depthParams.unpackAlignment).toBe(2);
  });

  it("computes torso-anchored relative depth calibration and metric calibration accurately", () => {
    const depthGrid = new Uint16Array(10 * 10).fill(10000);
    // Brighter (closer) torso around (0.5, 0.5)
    depthGrid[5 * 10 + 5] = 49151; // ~0.75
    const entry = {
      kind: "depth" as const,
      width: 10,
      height: 10,
      format: "r16u" as const,
      data: depthGrid,
    };

    const poseLandmarks = Array.from({ length: 25 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    // Shoulders (11,12) & hips (23,24) centered at (0.555, 0.555) -> rounds to pixel (5, 5)
    poseLandmarks[11] = { x: 0.5, y: 0.45, z: 0, visibility: 0.9 };
    poseLandmarks[12] = { x: 0.61, y: 0.45, z: 0, visibility: 0.9 };
    poseLandmarks[23] = { x: 0.5, y: 0.66, z: 0, visibility: 0.9 };
    poseLandmarks[24] = { x: 0.61, y: 0.66, z: 0, visibility: 0.9 };

    const relFrame = {
      pose: { landmarks: poseLandmarks },
      depth: { mode: "relative", subjectDepthNorm: 0.4 },
    } as unknown as SpatialFrame;

    const anchor = computeRelativeDepthAnchor(relFrame, entry, 1.8, 2.0);
    expect(anchor.mode).toBe("relative");
    expect(anchor.anchorVirtualDepth).toBe(1.8);
    expect(anchor.anchorRealDepth).toBeCloseTo(49151 / 65535, 3);

    const metricFrame = {
      depth: { mode: "metric", nearM: 0.4, farM: 5.2, subjectDepthM: 1.45, subjectDepthNorm: 0.7 },
    } as unknown as SpatialFrame;
    const metricAnchor = computeRelativeDepthAnchor(metricFrame, null);
    expect(metricAnchor.mode).toBe("metric");
    expect(metricAnchor.nearM).toBe(0.4);
    expect(metricAnchor.farM).toBe(5.2);
    expect(metricAnchor.anchorVirtualDepth).toBe(1.45);
  });

  it("builds valid 36,864-vertex relief geometry, orbit MVP matrix, 65,536 particle states, and GLSL helpers", () => {
    const geo = buildReliefGridGeometry(256, 144);
    expect(geo.vertexCount).toBe(36864);
    expect(geo.uvs.length).toBe(36864 * 2);
    expect(geo.triangleIndices.length).toBe(255 * 143 * 6);
    expect(geo.wireIndices.length).toBe(255 * 143 * 4);

    const mvp = buildOrbitMvpMatrix(16 / 9, 0.3, -0.15, 2.4);
    expect(mvp.length).toBe(16);
    expect(Array.from(mvp).every(Number.isFinite)).toBe(true);

    const particles = buildInitialParticleState(65536);
    expect(particles.length).toBe(65536 * 6);
    expect(particles[0]).toBeGreaterThanOrEqual(0);
    expect(particles[0]).toBeLessThanOrEqual(1);
    expect(SAMPLE_DEPTH16_GLSL).toContain("sampleDepth16Bilinear");
  });
});
