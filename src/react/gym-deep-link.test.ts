import { describe, expect, it } from "vitest";
import { getAllDimensions } from "../core/registry";
import {
  buildGymDeepLinkSearch,
  buildGymDeepLinkUrl,
  buildStudioTabSearch,
  parseGymDeepLink,
} from "./gym-deep-link";

describe("Gym deep links (parseGymDeepLink & buildGymDeepLinkSearch)", () => {
  it("returns null when no Gym deep-link query params exist", () => {
    expect(parseGymDeepLink("")).toBeNull();
    expect(parseGymDeepLink("?service=http://127.0.0.1:8780&tab=gym")).toBeNull();
    expect(parseGymDeepLink("?stack=does-not-exist")).toBeNull();
    expect(parseGymDeepLink("?category=nope")).toBeNull();
  });

  it("parses direct saved stack and custom sandbox stack deep links", () => {
    expect(parseGymDeepLink("?stack=sky-navigation")).toEqual({
      mode: "stacks",
      stackId: "sky-navigation",
      scenarioId: null,
    });
    expect(parseGymDeepLink("?stack=custom")).toEqual({
      mode: "stacks",
      stackId: null,
      scenarioId: "stack-custom",
    });
    expect(parseGymDeepLink("?stack=depth-creative&scenario=stack-sun-orb")).toEqual({
      mode: "stacks",
      stackId: "depth-creative",
      scenarioId: "stack-sun-orb",
    });
  });

  it("auto-resolves stacked scenarios directly from ?scenario= without requiring ?stack=", () => {
    expect(parseGymDeepLink("?scenario=stack-sky-nav")).toEqual({
      mode: "stacks",
      stackId: "sky-navigation",
      scenarioId: null,
    });
    expect(parseGymDeepLink("?scenario=stack-sun-orb")).toEqual({
      mode: "stacks",
      stackId: "depth-creative",
      scenarioId: "stack-sun-orb",
    });
    expect(parseGymDeepLink("?scenario=stack-custom")).toEqual({
      mode: "stacks",
      stackId: null,
      scenarioId: "stack-custom",
    });
  });

  it("parses solo category, dimension, solo scenario, and legacy scenario aliases", () => {
    expect(parseGymDeepLink("?category=face")).toEqual({
      mode: "solo",
      categoryId: "face",
      scenarioId: null,
    });
    expect(parseGymDeepLink("?scenario=solo-hands-chords")).toEqual({
      mode: "solo",
      categoryId: "hands",
      scenarioId: "solo-hands-chords",
    });
    expect(parseGymDeepLink("?scenario=point-select")).toEqual({
      mode: "solo",
      categoryId: "hands",
      scenarioId: "solo-hands",
    });

    const firstDim = getAllDimensions()[0];
    expect(firstDim).toBeDefined();
    expect(parseGymDeepLink(`?dimension=${firstDim.id}`)).toEqual({
      mode: "solo",
      categoryId: firstDim.categoryId,
      scenarioId: firstDim.gymScenarioId,
    });
  });

  it("parses discover, model, backdrop (with aliases), and workbench options safely", () => {
    expect(parseGymDeepLink("?discover=1")).toEqual({
      mode: "solo",
      categoryId: "hands",
      discover: true,
    });
    expect(
      parseGymDeepLink("?category=hands&model=backend:apple-vision-hands&backdrop=ar&workbench=xray"),
    ).toEqual({
      mode: "solo",
      categoryId: "hands",
      scenarioId: null,
      modelId: "backend:apple-vision-hands",
      backdrop: "ar-camera",
      workbench: "xray",
    });
    expect(parseGymDeepLink("?stack=sky-navigation&backdrop=pip&workbench=tune")).toEqual({
      mode: "stacks",
      stackId: "sky-navigation",
      scenarioId: null,
      backdrop: "canvas-pip",
      workbench: "tune",
    });
    // Unsafe model string or invalid workbench ignored
    expect(parseGymDeepLink("?category=hands&model=<script>&workbench=evil")).toEqual({
      mode: "solo",
      categoryId: "hands",
      scenarioId: null,
    });
  });

  it("builds minimal canonical URLs while preserving service, project, study, and request params", () => {
    const base = "?service=http%3A%2F%2F127.0.0.1%3A8780&study=tracker%2Fgym%2Fselect-and-drag&request=r3&category=face";
    const next = buildGymDeepLinkSearch(base, {
      mode: "stacks",
      categoryId: "hands",
      stackId: "sky-navigation",
      scenarioId: "stack-sky-nav",
    });
    const q = new URLSearchParams(next);
    expect(q.get("service")).toBe("http://127.0.0.1:8780");
    expect(q.get("study")).toBe("tracker/gym/select-and-drag");
    expect(q.get("request")).toBe("r3");
    expect(q.get("tab")).toBe("gym");
    expect(q.get("stack")).toBe("sky-navigation");
    expect(q.get("scenario")).toBeNull(); // default scenario omitted for clean URL
    expect(q.get("category")).toBeNull(); // stale solo param cleared

    const sunOrb = buildGymDeepLinkUrl("http://127.0.0.1:8794/studio/?service=http://127.0.0.1:8780", {
      mode: "stacks",
      categoryId: "hands",
      stackId: "depth-creative",
      scenarioId: "stack-sun-orb",
      backdrop: "ar-camera",
    });
    const sq = new URL(sunOrb).searchParams;
    expect(sq.get("stack")).toBe("depth-creative");
    expect(sq.get("scenario")).toBe("stack-sun-orb");
    expect(sq.get("backdrop")).toBe("ar-camera");
  });

  it("clears stale Gym params on non-Gym tab switches while preserving service, project, and study params", () => {
    const dirtyGym =
      "?service=http%3A%2F%2F127.0.0.1%3A8780&project=desk-magic&tab=gym&stack=sky-navigation&workbench=scope";

    const homeSearch = buildStudioTabSearch(dirtyGym, "home");
    const hq = new URLSearchParams(homeSearch);
    expect(hq.get("tab")).toBeNull();
    expect(hq.get("stack")).toBeNull();
    expect(hq.get("workbench")).toBeNull();
    expect(hq.get("service")).toBe("http://127.0.0.1:8780");
    expect(hq.get("project")).toBe("desk-magic");

    const trainSearch = buildStudioTabSearch(dirtyGym, "train");
    const tq = new URLSearchParams(trainSearch);
    expect(tq.get("tab")).toBe("train");
    expect(tq.get("stack")).toBeNull();
    expect(tq.get("project")).toBe("desk-magic");

    const studiesSearch = buildStudioTabSearch(dirtyGym, "datasets");
    expect(new URLSearchParams(studiesSearch).get("tab")).toBe("studies");
  });
});
