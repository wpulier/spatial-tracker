import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_MODALITIES } from "../protocol";
import {
  BUILTIN_CATEGORIES,
  getBackendModelManifestEntry,
  KNOWN_BACKEND_DIMENSION_SUPPORT,
  MANIFEST_BACKEND_MODELS,
  MANIFEST_DOWNLOAD_KEYS,
  MANIFEST_LEGACY_ENGINE_ALIASES,
  MANIFEST_MODALITIES,
  MANIFEST_VERSION,
  resolveLegacyEngineId,
} from "./registry";

const MANIFEST_JSON_PATH = path.resolve(__dirname, "../../manifest/spatial-tracker-manifest.json");
const VALID_POOLS = new Set(["ane", "inproc-fast", "worker-onnx", "worker-heavy"]);

describe("Single-Source Manifest Parity (manifest/spatial-tracker-manifest.json <-> TypeScript)", () => {
  it("matches manifest/spatial-tracker-manifest.json exactly with zero drift", () => {
    expect(fs.existsSync(MANIFEST_JSON_PATH)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(MANIFEST_JSON_PATH, "utf8")) as {
      version: number;
      modalities: string[];
      legacyEngineAliases: Record<string, string>;
      downloadKeys: Record<string, unknown>;
      backendModels: Array<{
        id: string;
        category: string;
        downloadKey: string | null;
        workerPool: string;
        dimensionSupport?: Record<string, string>;
      }>;
    };

    expect(raw.version).toBe(MANIFEST_VERSION);
    expect(raw.modalities).toEqual([...MANIFEST_MODALITIES]);
    expect(raw.modalities).toEqual([...ALL_MODALITIES]);
    expect(raw.legacyEngineAliases).toEqual(MANIFEST_LEGACY_ENGINE_ALIASES);
    expect(Object.keys(raw.downloadKeys)).toEqual(Object.keys(MANIFEST_DOWNLOAD_KEYS));
    expect(raw.backendModels.length).toBe(MANIFEST_BACKEND_MODELS.length);
    expect(raw.backendModels.length).toBeGreaterThanOrEqual(60);
  });

  it("ensures every built-in category, backend model, download key, alias, and workerPool is valid", () => {
    const modalitySet = new Set<string>(MANIFEST_MODALITIES);
    for (const cat of BUILTIN_CATEGORIES) {
      expect(modalitySet.has(cat.id), `Category ${cat.id} missing from manifest`).toBe(true);
    }

    const seenIds = new Set<string>();
    for (const m of MANIFEST_BACKEND_MODELS) {
      expect(seenIds.has(m.id), `Duplicate manifest model ID ${m.id}`).toBe(false);
      seenIds.add(m.id);
      expect(modalitySet.has(m.category), `Invalid category ${m.category} on ${m.id}`).toBe(true);
      expect(VALID_POOLS.has(m.workerPool), `Invalid workerPool ${m.workerPool} on ${m.id}`).toBe(
        true,
      );
      if (m.downloadKey) {
        expect(
          MANIFEST_DOWNLOAD_KEYS[m.downloadKey],
          `Model ${m.id} references unknown downloadKey ${m.downloadKey}`,
        ).toBeDefined();
      }
      if (m.dimensionSupport) {
        expect(KNOWN_BACKEND_DIMENSION_SUPPORT[m.id]).toEqual(m.dimensionSupport);
      }
    }

    for (const [alias, target] of Object.entries(MANIFEST_LEGACY_ENGINE_ALIASES)) {
      expect(seenIds.has(target), `Alias ${alias} points to unknown model ${target}`).toBe(true);
      expect(resolveLegacyEngineId(alias)).toBe(target);
      expect(getBackendModelManifestEntry(alias)?.id).toBe(target);
    }
  });
});
