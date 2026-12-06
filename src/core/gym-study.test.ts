import { describe, expect, it } from "vitest";
import { createFactoryDefaultsState, normalizeLoadedDefaults } from "./defaults-store";
import { gymLabelKinds, gymStudyStamp, mergeScenarioBindings, sessionRecipe } from "./gym-study";
import { createInitialLabSession, enterSoloGymSession, enterStackGymSession } from "./session-store";

// The recipe sections service/datasets/scenario_defaults.py promotes (SECTIONS there).
const SECTIONS = ["modelOverrides", "modelParamOverrides", "actionBindings", "interactionConfig", "calibrationOverrides", "actionShapers", "activeStackId"];

describe("Gym recordings as QA studies", () => {
  const defaults = createFactoryDefaultsState();
  const base = createInitialLabSession(defaults, [], "gym-solo");

  it("files a Solo recording under tracker/gym/<scenario> with its live settings and defaults home", () => {
    const solo = enterSoloGymSession(base, defaults, "hands");
    const stamp = gymStudyStamp(solo, { scenarioId: "solo-hands", scenarioTitle: "Hands" });
    expect(stamp).not.toBeNull();
    expect(stamp!.projectId).toBe("tracker");
    expect(stamp!.surface).toBe("gym");
    expect(stamp!.study).toBe("solo-hands");
    expect(stamp!.defaultsTarget).toEqual({ kind: "gym-solo", categoryId: "hands", scenarioId: "solo-hands" });
    expect(Object.keys(stamp!.recipe).sort()).toEqual([...SECTIONS].sort());
    expect(stamp!.recipe.actionBindings.select).toEqual({ enabled: true, primitiveId: "pinch-down" });
    expect(stamp!.performed.select).toBe("pinch-down");
    // Only what the scorer can grade, from what was live; never a goal.
    expect(stamp!.studyLabels.kinds).toEqual(["select", "rest"]);
    expect(stamp).not.toHaveProperty("studyQuestion");
    // Serving params ride along separately; they aren't calibration.
    expect(stamp!.recipe.calibrationOverrides).not.toHaveProperty("modelParams");
    expect(stamp!.recipe.calibrationOverrides).not.toHaveProperty("actionShapers");
  });

  it("files a Stack recording under its stack id, promoted into that stack", () => {
    const stack = enterStackGymSession(base, defaults, "expert-sky-solo");
    const stamp = gymStudyStamp(stack, { scenarioId: "stack-sky-nav", stackName: "Expert sky" });
    expect(stamp!.study).toBe("expert-sky-solo");
    expect(stamp!.defaultsTarget).toEqual({ kind: "gym-stack", stackId: "expert-sky-solo", scenarioId: "stack-sky-nav" });
    expect(stamp!.recipe.activeStackId).toBe("expert-sky-solo");
    expect(stamp!.recipe.modelOverrides.hands).toBeTruthy();
  });

  it("has no study outside the Gym or for an unsaved custom stack", () => {
    expect(gymStudyStamp({ ...base, mode: "sandbox" }, { scenarioId: "stack-custom" })).toBeNull();
    expect(gymStudyStamp({ ...base, mode: "gym-stack", activeStackId: null }, { scenarioId: "stack-custom" })).toBeNull();
  });

  it("label kinds come only from gradeable live actions", () => {
    expect(gymLabelKinds({ aim: { enabled: true, primitiveId: "palm-center" } })).toEqual([]);
    expect(gymLabelKinds({ select: { enabled: true, primitiveId: "pinch-down" }, close: { enabled: true, primitiveId: "swipe-away" } })).toEqual([
      "select",
      "dismiss",
      "rest",
    ]);
  });

  it("promoted Solo bindings lay over the plugin's, per action", () => {
    const plugin = { aim: { enabled: true, primitiveId: "relaxed-hand" }, select: { enabled: true, primitiveId: "pinch-down" } };
    expect(mergeScenarioBindings(plugin, undefined)).toBe(plugin);
    expect(mergeScenarioBindings(plugin, { actionBindings: { select: { primitiveId: "pinch-release" } } })).toEqual({
      aim: { enabled: true, primitiveId: "relaxed-hand" },
      select: { enabled: true, primitiveId: "pinch-release" },
    });
  });

  it("Studio keeps promoted Solo overrides through its whole-document save", () => {
    const withOverride = { ...defaults, gymScenarioOverrides: { "solo-hands": { actionBindings: { select: { primitiveId: "pinch-release" } }, promotedNote: "run x" } } };
    const round = normalizeLoadedDefaults(JSON.parse(JSON.stringify(withOverride)));
    expect(round.gymScenarioOverrides?.["solo-hands"]?.actionBindings?.select?.primitiveId).toBe("pinch-release");
    expect(normalizeLoadedDefaults(defaults)).not.toHaveProperty("gymScenarioOverrides");
  });

  it("the recipe is plain JSON (it is uploaded as session meta)", () => {
    const solo = enterSoloGymSession(base, defaults, "hands");
    const recipe = sessionRecipe(solo);
    expect(JSON.parse(JSON.stringify(recipe))).toEqual(recipe);
  });
});

describe("promoted here, not yet shipped", () => {
  it("lists a Solo scenario's promoted binding and a stack's saved changes against the factory", async () => {
    const { unshippedDefaults } = await import("./gym-study");
    const factory = createFactoryDefaultsState();
    const saved = {
      ...factory,
      gymScenarioOverrides: { "solo-hands": { actionBindings: { select: { primitiveId: "pinch-release" } } } },
      stacks: factory.stacks.map((s) => (s.id === "expert-sky-solo" ? { ...s, calibrationOverrides: { ...s.calibrationOverrides, pinchThreshold: 0.07, mirrorX: false } } : s)),
    };
    const plugin = { select: { enabled: true, primitiveId: "pinch-down" } };
    expect(unshippedDefaults(saved, factory, { kind: "gym-solo", scenarioId: "solo-hands", categoryId: "hands" }, plugin)).toEqual([
      { path: "actionBindings.select.primitiveId", factory: "pinch-down", saved: "pinch-release" },
    ]);
    expect(unshippedDefaults(saved, factory, { kind: "gym-stack", stackId: "expert-sky-solo" })).toEqual([
      { path: "calibrationOverrides.pinchThreshold", factory: 0.055, saved: 0.07 },
    ]);
    expect(unshippedDefaults(factory, factory, { kind: "gym-stack", stackId: "expert-sky-solo" })).toEqual([]);
  });
});

describe("the scenario's saved defaults, apart from live tuning", () => {
  it("ignores what was tuned live and includes what was promoted", async () => {
    const { savedScenarioRecipe } = await import("./gym-study");
    const defaults = createFactoryDefaultsState();
    const solo = enterSoloGymSession(createInitialLabSession(defaults, [], "gym-solo"), defaults, "hands");
    const tunedLive = {
      ...solo,
      calibration: { ...solo.calibration, pinchThreshold: 0.091 },
      actionBindings: { ...solo.actionBindings, select: { enabled: true, primitiveId: "fist-drag" } },
    } as typeof solo;
    const plugin = { aim: { enabled: true, primitiveId: "relaxed-hand" }, select: { enabled: true, primitiveId: "pinch-down" } };
    const saved = savedScenarioRecipe(tunedLive, defaults, "solo-hands", plugin)!;
    expect(saved.actionBindings.select).toEqual({ enabled: true, primitiveId: "pinch-down" });
    expect(saved.calibrationOverrides.pinchThreshold).not.toBe(0.091);
    const promoted = { ...defaults, gymScenarioOverrides: { "solo-hands": { actionBindings: { select: { primitiveId: "pinch-release" } }, calibrationOverrides: { pinchThreshold: 0.06 } } } };
    const after = savedScenarioRecipe(tunedLive, promoted, "solo-hands", plugin)!;
    expect(after.actionBindings.select.primitiveId).toBe("pinch-release");
    expect(after.calibrationOverrides.pinchThreshold).toBe(0.06);
    expect(after.actionBindings.aim).toEqual({ enabled: true, primitiveId: "relaxed-hand" });
  });
});

describe("live record target sync & context filtering", () => {
  it("notifies subscribers when setGymRecordTarget changes and filters studies for the active Gym stack/solo", async () => {
    const { setGymRecordTarget, subscribeGymRecordTarget, studyBelongsToGymContext } = await import("./gym-study");
    let calls = 0;
    const unsub = subscribeGymRecordTarget(() => {
      calls += 1;
    });
    setGymRecordTarget("stack:sky-navigation", "select-and-drag");
    expect(calls).toBe(1);
    unsub();
    setGymRecordTarget("stack:sky-navigation", null);
    expect(calls).toBe(1);

    const stackSession = { mode: "gym-stack" as const, activeStackId: "sky-navigation" };
    expect(
      studyBelongsToGymContext(
        { surface: "gym", id: "select-and-drag", defaultsTarget: { kind: "gym-stack", stackId: "sky-navigation" } },
        stackSession,
        "stack-sky-nav",
      ),
    ).toBe(true);
    expect(
      studyBelongsToGymContext(
        { surface: "gym", id: "sky-navigation", defaultsTarget: null },
        stackSession,
        "stack-sky-nav",
      ),
    ).toBe(true);
    expect(
      studyBelongsToGymContext(
        { surface: "gym", id: "other-stack", defaultsTarget: { kind: "gym-stack", stackId: "depth-creative" } },
        stackSession,
        "stack-sky-nav",
      ),
    ).toBe(false);
  });
});
