import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState, setCategoryDefault } from "./defaults-store";
import {
  applyStackPresetToProjectPure,
  getProjectEffectiveCategories,
  manifestToProjectRecord,
  resetProjectRecordPure,
  resolveModelForProject,
  resolveProjectRuntime,
  setProjectGestureBindingPure,
  setProjectModelOverridePure,
  type SpatialProjectManifest,
} from "./projects-store";

const PROJECT_A_MANIFEST: SpatialProjectManifest = {
  id: "project-sky",
  name: "Project Sky",
  description: "Interactive viewport steering",
  categories: ["hands"],
  actions: ["aim", "select", "pan", "zoom", "close"],
  defaultActionBindings: {
    aim: { enabled: true, primitiveId: "palm-center" },
    select: { enabled: true, primitiveId: "pinch-release" },
    pan: { enabled: true, primitiveId: "pinch-drag" },
    zoom: { enabled: true, primitiveId: "two-hand-pinch" },
    close: { enabled: true, primitiveId: "swipe-away" },
  },
  defaultStackId: "sky-navigation",
};

const PROJECT_B_MANIFEST: SpatialProjectManifest = {
  id: "project-telemetry",
  name: "Project Telemetry",
  description: "Pure 3D hand telemetry without gestures",
  categories: ["hands"],
  recommendedModels: { hands: "browser:mediapipe-hands" },
  actions: [],
};

describe("Per-Project Defaults Store & Multi-Project Isolation", () => {
  it("inherits Tracker Global Defaults unless explicitly pinned per project", () => {
    let defaults = createFactoryDefaultsState();
    defaults = setCategoryDefault(defaults, "hands", "backend:apple-vision-hands");

    const projA = manifestToProjectRecord(PROJECT_A_MANIFEST, null, 1000);
    const projB = manifestToProjectRecord(PROJECT_B_MANIFEST, null, 1000);

    // Project A has no hands override -> inherits Tracker Global Default
    const resA = resolveModelForProject(defaults, projA, "hands");
    expect(resA).toEqual({ modelId: "backend:apple-vision-hands", source: "tracker-default" });

    // Project B pinned browser:mediapipe-hands -> completely insulated from Tracker Global Default!
    const resB = resolveModelForProject(defaults, projB, "hands");
    expect(resB).toEqual({ modelId: "browser:mediapipe-hands", source: "project-override" });

    // Changing Tracker Global Default propagates to Project A, NEVER touches Project B
    const updatedDefaults = setCategoryDefault(defaults, "hands", "backend:wilor-mini");
    expect(resolveModelForProject(updatedDefaults, projA, "hands")).toEqual({
      modelId: "backend:wilor-mini",
      source: "tracker-default",
    });
    expect(resolveModelForProject(updatedDefaults, projB, "hands")).toEqual({
      modelId: "browser:mediapipe-hands",
      source: "project-override",
    });

    // Unpinning Project B restores Tracker Global Default inheritance
    const unpinnedB = setProjectModelOverridePure(projB, updatedDefaults, "hands", null, 2000);
    expect(resolveModelForProject(updatedDefaults, unpinnedB, "hands")).toEqual({
      modelId: "backend:wilor-mini",
      source: "tracker-default",
    });
  });

  it("keeps gesture bindings strictly scoped to declared actions and dynamically activates required categories", () => {
    const defaults = createFactoryDefaultsState();
    const projA = manifestToProjectRecord(PROJECT_A_MANIFEST, null, 1000);
    const projB = manifestToProjectRecord(PROJECT_B_MANIFEST, null, 1000);

    // Telemetry-only Project B has ALL gesture channels disabled
    const rtB = resolveProjectRuntime(defaults, projB, [], { consumerClean: true });
    expect(Object.values(rtB.uxProfile.enabledChannels).every((v) => v === false)).toBe(true);
    expect(rtB.router.hands.enabled).toBe(true);
    expect(rtB.router.face.enabled).toBe(false);

    // Flipping Project A's Aim gesture to Eye Gaze clears preset to Custom (`null`) and activates `face` + `gazeTarget`
    const gazeA = setProjectGestureBindingPure(projA, "aim", { enabled: true, primitiveId: "eye-gaze" }, 2000);
    expect(gazeA.activeStackId).toBeNull();
    expect(getProjectEffectiveCategories(gazeA)).toContain("face");
    const rtA = resolveProjectRuntime(defaults, gazeA, [], { consumerClean: true });
    expect(rtA.router.face.enabled).toBe(true);
    expect(rtA.layers.face).toBe(true);
    expect(rtA.layers.gazeTarget).toBe(true);
    expect(rtA.uxProfile.bindings.aim).toBe("eye-gaze");
    // Undeclared channels stay disabled
    expect(rtA.uxProfile.enabledChannels.grabThrow).toBe(false);
    expect(rtA.uxProfile.enabledChannels.walkDepth).toBe(false);
  });

  it("preserves user overrides on idempotent re-registration and supports clean preset application & reset", () => {
    const defaults = createFactoryDefaultsState();
    let projA = manifestToProjectRecord(PROJECT_A_MANIFEST, null, 1000);
    projA = setProjectGestureBindingPure(projA, "pan", { enabled: true, primitiveId: "fist-drag" }, 2000);
    projA = setProjectModelOverridePure(projA, defaults, "hands", "backend:rtmw3d", 2001);

    // Re-registering with updated description/URL must keep the user's fist-drag & rtmw3d pin
    const reregistered = manifestToProjectRecord(
      { ...PROJECT_A_MANIFEST, description: "New description", url: "http://localhost:3000/motor" },
      projA,
      3000,
    );
    expect(reregistered.description).toBe("New description");
    expect(reregistered.url).toBe("http://localhost:3000/motor");
    expect(reregistered.actionBindings.pan.primitiveId).toBe("fist-drag");
    expect(reregistered.modelOverrides.hands).toBe("backend:rtmw3d");

    // Applying a built-in stack preset updates declared gesture bindings cleanly
    const withDepthPreset = applyStackPresetToProjectPure(reregistered, defaults, "open-hand-depth", 4000);
    expect(withDepthPreset.activeStackId).toBe("open-hand-depth");
    expect(withDepthPreset.actionBindings.select.primitiveId).toBe("depth-poke");

    // Resetting restores original manifest defaults cleanly
    const reset = resetProjectRecordPure(withDepthPreset, PROJECT_A_MANIFEST, 5000);
    expect(reset.actionBindings.pan.primitiveId).toBe("pinch-drag");
    expect(reset.actionBindings.select.primitiveId).toBe("pinch-release");
    expect(reset.modelOverrides).toEqual({});
  });
});
