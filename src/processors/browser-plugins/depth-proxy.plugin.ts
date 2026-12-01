import {
  BROWSER_ENGINE_CATALOG,
  decodeUint8Base64,
  encodeUint8Base64,
  type SpatialNormalField,
} from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import { buildDepthProxyField } from "../edges-lines-processor";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:depth-proxy")!;

export class DepthProxyPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "depth" as const;
  readonly needsRgba = true;

  private prevGrid: Float32Array | null = null;
  private prevSubjectDepth: number | null = null;

  isLoaded(): boolean {
    return true;
  }

  isWarming(): boolean {
    return false;
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    const t0 = performance.now();
    const raw = buildDepthProxyField({
      hands: input.handsSoFar ?? [],
      face: input.faceSoFar ?? null,
      rgba: input.rgba160 ?? null,
      width: 160,
      height: 90,
      mirrorX: input.calibration.mirrorX,
    });

    // Silky motion-adaptive temporal smoothing so body-to-hands glow transitions smoothly with 0 shimmer
    const temporalAlpha = Math.max(0.12, Math.min(0.95, Number(input.modelParams?.temporalAlpha ?? 0.36)));
    const w = raw.width;
    const h = raw.height;
    const n = w * h;
    const rawBytes = decodeUint8Base64(raw.gridBase64);
    const outBytes = new Uint8Array(n);
    const prev = this.prevGrid && this.prevGrid.length === n ? this.prevGrid : null;
    const nextBuf = prev ?? new Float32Array(n);
    const staticA = Math.max(0.1, Math.min(0.6, temporalAlpha * 0.48));
    const motionA = Math.max(staticA + 0.18, Math.min(0.9, temporalAlpha * 1.5 + 0.2));

    for (let i = 0; i < n; i++) {
      const v = rawBytes[i] / 255;
      if (prev) {
        const diff = Math.abs(v - prev[i]);
        const mw = Math.max(0, Math.min(1, (diff - 0.015) / 0.1));
        const a = staticA + (motionA - staticA) * mw;
        nextBuf[i] = prev[i] * (1 - a) + v * a;
      } else {
        nextBuf[i] = v;
      }
      outBytes[i] = Math.round(nextBuf[i] * 255);
    }
    this.prevGrid = nextBuf;

    const smoothSubj =
      this.prevSubjectDepth !== null
        ? this.prevSubjectDepth * 0.72 + raw.subjectDepthNorm * 0.28
        : raw.subjectDepthNorm;
    this.prevSubjectDepth = smoothSubj;

    const depth = {
      ...raw,
      gridBase64: encodeUint8Base64(outBytes),
      subjectDepthNorm: Number(smoothSubj.toFixed(4)),
    };

    let normals: SpatialNormalField | undefined;
    if (input.requestedSignals?.has("depthNormals")) {
      const rgb = new Uint8Array(n * 3);
      for (let y = 0; y < h; y++) {
        const ym = Math.max(0, y - 1);
        const yp = Math.min(h - 1, y + 1);
        for (let x = 0; x < w; x++) {
          const xm = Math.max(0, x - 1);
          const xp = Math.min(w - 1, x + 1);
          const gx = (nextBuf[y * w + xp] - nextBuf[y * w + xm]) * 2.2;
          const gy = (nextBuf[yp * w + x] - nextBuf[ym * w + x]) * 2.2;
          const nx = -gx * 3.5;
          const ny = -gy * 3.5;
          const nz = 1;
          const mag = Math.hypot(nx, ny, nz) + 1e-6;
          const o = (y * w + x) * 3;
          rgb[o] = Math.round(((nx / mag) * 0.5 + 0.5) * 255);
          rgb[o + 1] = Math.round(((ny / mag) * 0.5 + 0.5) * 255);
          rgb[o + 2] = Math.round(((nz / mag) * 0.5 + 0.5) * 255);
        }
      }
      normals = {
        width: w,
        height: h,
        rgbBase64: encodeUint8Base64(rgb),
        engineId: this.descriptor.id,
      };
    }

    const dt = performance.now() - t0;
    ctx.setStatus(this.descriptor.id, "active", `Live · ${dt.toFixed(1)}ms`, dt);
    return {
      depth,
      ...(normals ? { normals } : {}),
      activeEngines: { depth: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        depth: {
          requestedModelId: this.descriptor.id,
          actualModelId: this.descriptor.id,
          runtimeTag: this.descriptor.runtimeTag ?? "CPU",
          state: "live",
          epoch: 0,
          latencyMs: Number(dt.toFixed(2)),
          framesFromModel: 1,
          signature: this.descriptor.signature,
        },
      },
    };
  }

  flush(): void {
    this.prevGrid = null;
    this.prevSubjectDepth = null;
  }

  dispose(): void {
    this.flush();
  }
}
