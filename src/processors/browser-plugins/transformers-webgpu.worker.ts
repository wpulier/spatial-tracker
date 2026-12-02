/**
 * Dedicated Lazy WebGPU Worker for `@huggingface/transformers`.
 *
 * Strictly loaded ONLY inside a Web Worker when the user explicitly selects
 * `browser:rmbg-webgpu`, `browser:florence2-webgpu`, or `browser:moonshine-webgpu`.
 * Zero main-thread blocking and 0 KB impact on the root `@spatial-tracker/sdk/provider` bundle.
 */

interface WorkerRequest {
  id: number;
  task: "rmbg" | "florence2" | "moonshine" | "dispose";
  rgba?: Uint8ClampedArray;
  width?: number;
  height?: number;
  prompt?: string;
  pcm?: Float32Array;
}

type TransformersMod = typeof import("@huggingface/transformers");

let tfMod: TransformersMod | null = null;
const pipelines = new Map<string, unknown>();
const pipelineDevices = new Map<string, "webgpu" | "wasm">();
let forceWasm = false;

async function ensureTransformers(): Promise<TransformersMod> {
  if (!tfMod) {
    tfMod = await import("@huggingface/transformers");
    if (tfMod.env) {
      tfMod.env.allowLocalModels = false;
    }
  }
  return tfMod;
}

function hasWebGpu(): boolean {
  return !forceWasm && typeof navigator !== "undefined" && "gpu" in navigator;
}

async function getOrCreatePipeline(key: string, task: string, modelId: string): Promise<unknown> {
  const existing = pipelines.get(key);
  if (existing) return existing;
  const mod = await ensureTransformers();
  const buildPipeline = mod.pipeline as unknown as (
    t: string,
    m: string,
    opts?: Record<string, unknown>,
  ) => Promise<unknown>;

  if (hasWebGpu()) {
    try {
      const pipe = await buildPipeline(task, modelId, { device: "webgpu", dtype: "fp32" });
      pipelines.set(key, pipe);
      pipelineDevices.set(key, "webgpu");
      return pipe;
    } catch {
      forceWasm = true;
    }
  }
  const pipe = await buildPipeline(task, modelId, { device: "wasm", dtype: "q8" });
  pipelines.set(key, pipe);
  pipelineDevices.set(key, "wasm");
  return pipe;
}

async function runWithWebGpuFallback<T>(
  key: string,
  task: string,
  modelId: string,
  exec: (pipe: unknown) => Promise<T>,
): Promise<T> {
  const pipe = await getOrCreatePipeline(key, task, modelId);
  try {
    return await exec(pipe);
  } catch (err) {
    if (pipelineDevices.get(key) === "webgpu") {
      // Lazy WebGPU failure on first inference — evict broken WebGPU pipeline and retry once on WASM
      forceWasm = true;
      pipelines.delete(key);
      pipelineDevices.delete(key);
      const wasmPipe = await getOrCreatePipeline(key, task, modelId);
      return await exec(wasmPipe);
    }
    throw err;
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;
  const t0 = performance.now();

  try {
    if (msg.task === "dispose") {
      pipelines.clear();
      pipelineDevices.clear();
      self.postMessage({ id: msg.id, ok: true });
      return;
    }

    if (msg.task === "rmbg" && msg.rgba && msg.width && msg.height) {
      const mod = await ensureTransformers();
      const rawImg = new mod.RawImage(msg.rgba, msg.width, msg.height, 4);
      const out = await runWithWebGpuFallback("rmbg", "image-segmentation", "briaai/RMBG-1.4", (pipe) =>
        (pipe as (img: unknown) => Promise<Array<{ mask?: { data: Uint8Array; width: number; height: number } }>>)(
          rawImg,
        ),
      );
      const mask = out?.[0]?.mask;
      if (!mask) {
        self.postMessage({ id: msg.id, ok: false, error: "Empty RMBG mask" });
        return;
      }
      const copy = new Uint8Array(mask.data);
      self.postMessage({
        id: msg.id,
        ok: true,
        task: "rmbg",
        maskData: copy,
        width: mask.width,
        height: mask.height,
        latencyMs: performance.now() - t0,
      });
      return;
    }

    if (msg.task === "florence2" && msg.rgba && msg.width && msg.height) {
      const mod = await ensureTransformers();
      const rawImg = new mod.RawImage(msg.rgba, msg.width, msg.height, 4);
      const rawPrompt = (msg.prompt || "phone, person, cup").trim();
      const cleaned = rawPrompt
        .replace(/^(point to|find|locate|where is|count)\s+(the|my|a|an)?\s*/i, "")
        .split(/[,&]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const labels = cleaned.length > 0 ? cleaned.slice(0, 6) : ["phone", "cup", "person"];
      const results = await runWithWebGpuFallback(
        "florence2",
        "zero-shot-object-detection",
        "Xenova/owlvit-base-patch32",
        (pipe) =>
          (
            pipe as (
              img: unknown,
              lbls: string[],
            ) => Promise<Array<{ label: string; score: number; box: { xmin: number; ymin: number; xmax: number; ymax: number } }>>
          )(rawImg, labels),
      );
      const boxes = (results ?? [])
        .filter((r) => r.score >= 0.14)
        .slice(0, 10)
        .map((r) => ({
          x: Math.max(0, Math.min(1, r.box.xmin / msg.width!)),
          y: Math.max(0, Math.min(1, r.box.ymin / msg.height!)),
          w: Math.max(0.01, Math.min(1, (r.box.xmax - r.box.xmin) / msg.width!)),
          h: Math.max(0.01, Math.min(1, (r.box.ymax - r.box.ymin) / msg.height!)),
          label: r.label,
          score: Number(r.score.toFixed(2)),
        }));
      const points = boxes.map((b) => ({
        x: Number((b.x + b.w * 0.5).toFixed(4)),
        y: Number((b.y + b.h * 0.5).toFixed(4)),
        label: b.label,
        score: b.score,
      }));
      self.postMessage({
        id: msg.id,
        ok: true,
        task: "florence2",
        prompt: rawPrompt,
        boxes,
        points,
        latencyMs: performance.now() - t0,
      });
      return;
    }

    if (msg.task === "moonshine" && msg.pcm && msg.pcm.length > 400) {
      const out = await runWithWebGpuFallback(
        "moonshine",
        "automatic-speech-recognition",
        "onnx-community/moonshine-tiny-ONNX",
        (pipe) => (pipe as (audio: Float32Array) => Promise<{ text?: string }>)(msg.pcm!),
      );
      self.postMessage({
        id: msg.id,
        ok: true,
        task: "moonshine",
        transcript: (out?.text ?? "").trim(),
        latencyMs: performance.now() - t0,
      });
      return;
    }

    self.postMessage({ id: msg.id, ok: false, error: `Unsupported worker task: ${msg.task}` });
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: performance.now() - t0,
    });
  }
};
