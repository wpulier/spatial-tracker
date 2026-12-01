import { BROWSER_ENGINE_CATALOG } from "../../protocol";
import type {
  BrowserEnginePlugin,
  BrowserFrameInput,
  BrowserFramePatch,
  BrowserPluginContext,
} from "../../core/plugin-types";
import { extractEdgesAndLinesFromRgba } from "../edges-lines-processor";

const DESCRIPTOR = BROWSER_ENGINE_CATALOG.find((e) => e.id === "browser:sobel-hough")!;

export class SobelHoughPlugin implements BrowserEnginePlugin {
  readonly descriptor = DESCRIPTOR;
  readonly categoryId = "geometry" as const;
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
    const geo = extractEdgesAndLinesFromRgba(
      rgba,
      160,
      90,
      input.calibration.edgeThreshold,
      input.calibration.mirrorX,
    );
    const dt = performance.now() - t0;
    ctx.setStatus(this.descriptor.id, "active", `Live · ${dt.toFixed(1)}ms (${geo.lines.length} lines)`, dt);
    return {
      edges: geo.edges,
      lines: geo.lines,
      activeEngines: { geometry: this.descriptor.id },
      timingsMs: { [this.descriptor.id]: Number(dt.toFixed(2)) },
      routingStatus: {
        geometry: {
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
