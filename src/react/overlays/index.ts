import { registerOverlayRenderer } from "../../core/registry";
import { biometricsBadgeOverlayPlugin } from "./biometrics-badge-overlay";
import { customCategoryOverlayPlugin } from "./custom-category-overlay";
import { depthOverlayPlugin } from "./depth-overlay";
import { geometryOverlayPlugin } from "./geometry-overlay";
import { gestureConnectionOverlayPlugin } from "./gesture-connection-overlay";
import { groundingPinsOverlayPlugin } from "./grounding-pins-overlay";
import { humanOverlayPlugin } from "./human-overlay";
import { motionOverlayPlugin } from "./motion-overlay";
import { objectsSemanticsOverlayPlugin } from "./objects-semantics-overlay";
import { opticsSaliencyOverlayPlugin } from "./optics-saliency-overlay";
import { pointTrackOverlayPlugin } from "./point-track-overlay";
import { reticleWipeOverlayPlugin } from "./reticle-wipe-overlay";
import { segmentationOverlayPlugin } from "./segmentation-overlay";
import { wildlifeDocsOverlayPlugin } from "./wildlife-docs-overlay";
import { zonesOverlayPlugin } from "./zones-overlay";

let registered = false;

/**
 * Lazily registers all built-in Canvas overlay plugins into `core/registry.ts`
 * ONLY when `SpatialOverlayCanvas` mounts (preserving Guardrail #1: 0 KB root bundle overhead).
 */
export function ensureDefaultOverlaysRegistered(): void {
  if (registered) return;
  registered = true;
  registerOverlayRenderer(depthOverlayPlugin, { silent: true });
  registerOverlayRenderer(segmentationOverlayPlugin, { silent: true });
  registerOverlayRenderer(opticsSaliencyOverlayPlugin, { silent: true });
  registerOverlayRenderer(geometryOverlayPlugin, { silent: true });
  registerOverlayRenderer(motionOverlayPlugin, { silent: true });
  registerOverlayRenderer(objectsSemanticsOverlayPlugin, { silent: true });
  registerOverlayRenderer(wildlifeDocsOverlayPlugin, { silent: true });
  registerOverlayRenderer(humanOverlayPlugin, { silent: true });
  registerOverlayRenderer(pointTrackOverlayPlugin, { silent: true });
  registerOverlayRenderer(groundingPinsOverlayPlugin, { silent: true });
  registerOverlayRenderer(biometricsBadgeOverlayPlugin, { silent: true });
  registerOverlayRenderer(reticleWipeOverlayPlugin, { silent: true });
  registerOverlayRenderer(gestureConnectionOverlayPlugin, { silent: true });
  registerOverlayRenderer(zonesOverlayPlugin, { silent: true });
  registerOverlayRenderer(customCategoryOverlayPlugin, { silent: true });
}

export {
  biometricsBadgeOverlayPlugin,
  customCategoryOverlayPlugin,
  depthOverlayPlugin,
  geometryOverlayPlugin,
  gestureConnectionOverlayPlugin,
  groundingPinsOverlayPlugin,
  humanOverlayPlugin,
  motionOverlayPlugin,
  objectsSemanticsOverlayPlugin,
  opticsSaliencyOverlayPlugin,
  pointTrackOverlayPlugin,
  reticleWipeOverlayPlugin,
  segmentationOverlayPlugin,
  wildlifeDocsOverlayPlugin,
  zonesOverlayPlugin,
};
