import { describe, expect, it } from "vitest";
import { MANIFEST_BACKEND_MODELS } from "./generated-manifest";
import { PROJECT_BLUEPRINTS } from "./project-blueprints";
import { mergeModelCatalog } from "./registry";

describe("PROJECT_BLUEPRINTS manifest & catalog parity", () => {
  const validBackendIds = new Set(MANIFEST_BACKEND_MODELS.map((m) => m.id));
  const validBrowserIds = new Set(
    mergeModelCatalog([], {})
      .filter((e) => e.location === "browser")
      .map((e) => e.id),
  );

  it("only references real backend and browser engine IDs across all blueprints", () => {
    expect(PROJECT_BLUEPRINTS.length).toBeGreaterThanOrEqual(7);
    for (const bp of PROJECT_BLUEPRINTS) {
      for (const [cat, engId] of Object.entries(bp.modelOverrides)) {
        if (!engId) continue;
        const ok = engId.startsWith("backend:")
          ? validBackendIds.has(engId)
          : validBrowserIds.has(engId);
        expect(ok, `Blueprint "${bp.id}" modelOverrides.${cat} = "${engId}" is not in manifest/catalog`).toBe(true);
      }
      for (const [cat, engId] of Object.entries(bp.productionModels)) {
        if (engId === null || engId === undefined) continue;
        expect(
          validBrowserIds.has(engId),
          `Blueprint "${bp.id}" productionModels.${cat} = "${engId}" must be a real browser engine ID`,
        ).toBe(true);
      }
    }
  });
});
