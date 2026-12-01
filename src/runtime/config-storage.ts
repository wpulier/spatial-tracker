import {
  DEFAULT_TRACKER_CONFIG,
  type SpatialTrackerConfig,
} from "../protocol";

const CONFIG_STORAGE_KEY = "spatial-tracker-config-v1";
const configListeners = new Set<() => void>();
let cachedConfigRaw: string | null | undefined;
let cachedConfigVal: SpatialTrackerConfig = DEFAULT_TRACKER_CONFIG;

export function subscribeStoredConfig(cb: () => void): () => void {
  configListeners.add(cb);
  return () => configListeners.delete(cb);
}

export function getServerConfig(): SpatialTrackerConfig {
  return DEFAULT_TRACKER_CONFIG;
}

export function getClientConfig(): SpatialTrackerConfig {
  if (typeof window === "undefined") return DEFAULT_TRACKER_CONFIG;
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw === cachedConfigRaw) return cachedConfigVal;
    cachedConfigRaw = raw;
    if (!raw) {
      cachedConfigVal = DEFAULT_TRACKER_CONFIG;
      return cachedConfigVal;
    }
    const parsed = JSON.parse(raw) as Partial<SpatialTrackerConfig>;
    cachedConfigVal = {
      sourceKind: parsed.sourceKind ?? DEFAULT_TRACKER_CONFIG.sourceKind,
      router: {
        ...DEFAULT_TRACKER_CONFIG.router,
        ...(parsed.router ?? {}),
        hands: { ...DEFAULT_TRACKER_CONFIG.router.hands, ...parsed.router?.hands },
        face: { ...DEFAULT_TRACKER_CONFIG.router.face, ...parsed.router?.face },
        pose: { ...DEFAULT_TRACKER_CONFIG.router.pose, ...parsed.router?.pose },
        subjects: { ...DEFAULT_TRACKER_CONFIG.router.subjects, ...parsed.router?.subjects },
        segmentation: { ...DEFAULT_TRACKER_CONFIG.router.segmentation, ...parsed.router?.segmentation },
        depth: { ...DEFAULT_TRACKER_CONFIG.router.depth, ...parsed.router?.depth },
        objects: { ...DEFAULT_TRACKER_CONFIG.router.objects, ...parsed.router?.objects },
        motion: { ...DEFAULT_TRACKER_CONFIG.router.motion, ...parsed.router?.motion },
        geometry: { ...DEFAULT_TRACKER_CONFIG.router.geometry, ...parsed.router?.geometry },
        semantics: { ...DEFAULT_TRACKER_CONFIG.router.semantics, ...parsed.router?.semantics },
        audio: { ...DEFAULT_TRACKER_CONFIG.router.audio, ...parsed.router?.audio },
        preprocess: { ...DEFAULT_TRACKER_CONFIG.router.preprocess, ...parsed.router?.preprocess },
      },
      layers: { ...DEFAULT_TRACKER_CONFIG.layers, ...parsed.layers },
      calibration: { ...DEFAULT_TRACKER_CONFIG.calibration, ...parsed.calibration },
      activeProfileId: parsed.activeProfileId ?? DEFAULT_TRACKER_CONFIG.activeProfileId,
    };
    return cachedConfigVal;
  } catch {
    cachedConfigVal = DEFAULT_TRACKER_CONFIG;
    return cachedConfigVal;
  }
}

export function writeStoredConfig(next: SpatialTrackerConfig): void {
  cachedConfigVal = next;
  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(next);
      cachedConfigRaw = serialized;
      window.localStorage.setItem(CONFIG_STORAGE_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  for (const cb of configListeners) cb();
}
