import { BROWSER_ENGINE_CATALOG } from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:canvas-clahe-gamma")!;

export class DarkBoostPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "preprocess" as const;
  readonly needsRgba = true;

  isLoaded(): boolean {
    return true;
  }

  isWarming(): boolean {
    return false;
  }

  runFrame(input: BrowserFrameInput, ctx: BrowserPluginContext): BrowserFramePatch | null {
    const rgba = input.rgba160;
    if (!rgba) return null;
    const t0 = performance.now();
    let lumaSum = 0;
    const pxCount = 160 * 90;
    for (let i = 0; i < pxCount; i += 4) {
      const off = i * 4;
      lumaSum += rgba[off] * 0.299 + rgba[off + 1] * 0.587 + rgba[off + 2] * 0.114;
    }
    const meanLuma = lumaSum / (pxCount / 4);
    const shouldBoost = Boolean(input.calibration.darkRoomBoost) || meanLuma < 65;
    if (shouldBoost) {
      const gamma = Math.max(0.45, Math.min(0.84, 0.36 + meanLuma / 145));
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = Math.min(255, Math.round(Math.pow(rgba[i] / 255, gamma) * 255));
        rgba[i + 1] = Math.min(255, Math.round(Math.pow(rgba[i + 1] / 255, gamma) * 255));
        rgba[i + 2] = Math.min(255, Math.round(Math.pow(rgba[i + 2] / 255, gamma) * 255));
      }
    }
    const dt = performance.now() - t0;
    ctx.setStatus(
      this.descriptor.id,
      "active",
      shouldBoost ? `Boost ON · Luma ${meanLuma.toFixed(0)}` : `Standby · Luma ${meanLuma.toFixed(0)}`,
      dt,
    );
    return {
      preprocess: {
        mode: shouldBoost ? "clahe-gamma" : "passthrough",
        meanLuma: Number(meanLuma.toFixed(1)),
        boostApplied: shouldBoost,
        addedLatencyMs: Number(dt.toFixed(2)),
        engineId: this.descriptor.id,
      },
      activeEngines: { preprocess: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        preprocess: {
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

  dispose(): void {
    // stateless
  }
}
