/**
 * Shared engine-ID classification helpers (`src/core/engine-id.ts`).
 *
 * ZERO external dependencies — safe inside `src/core/*`, `@spatial-tracker/sdk/provider`,
 * and browser/Hub routing layers. Recognizes built-in Hub engines (`backend:*`) as well as
 * local/custom trained ONNX models (`custom-detector:*`, `custom-fewshot:*`, `custom-temporal:*`).
 */

export const CUSTOM_MODEL_PREFIXES = [
  "custom-detector:",
  "custom-fewshot:",
  "custom-temporal:",
] as const;

export function isCustomModelId(id: string | null | undefined): boolean {
  if (!id) return false;
  return (
    id.startsWith("custom-detector:") ||
    id.startsWith("custom-fewshot:") ||
    id.startsWith("custom-temporal:")
  );
}

export function isBackendEngineId(id: string | null | undefined): boolean {
  if (!id) return false;
  return id.startsWith("backend:") || isCustomModelId(id);
}

/**
 * Returns true when a custom model (`custom-detector:*`, `custom-fewshot:*`, `custom-temporal:*`)
 * declares a standalone web ONNX bundle URL in `modelParams[modelId].bundleUrl` so it can execute
 * locally in WebGPU/WASM without the `:8770` Hub.
 */
export function hasCustomBrowserBundle(
  modelId: string | null | undefined,
  modelParams?: Record<string, Record<string, unknown>> | null,
): boolean {
  if (!modelId || !isCustomModelId(modelId) || !modelParams) return false;
  const entry = modelParams[modelId];
  return Boolean(entry && typeof entry.bundleUrl === "string" && entry.bundleUrl.trim().length > 0);
}
