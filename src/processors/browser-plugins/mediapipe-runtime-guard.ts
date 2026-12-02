/**
 * Shared runtime failure guard & bounded client diagnostic ring for browser MediaPipe plugins.
 *
 * Prevents silent 50fps error loops when WebGL / ML-Drift shaders fail lazily on frame 1
 * (e.g., `Calculator::Open() ... No support of const`):
 * - Immediately closes the broken GPU graph and performs a 1-shot CPU WASM fallback.
 * - Trips a clean circuit breaker into `state: "unavailable"` if CPU also fails persistently.
 * - Records deduplicated high-signal warnings/errors into a 100-entry ring inspectable by Studio.
 */

export type BrowserDiagnosticLevel = "info" | "warn" | "error";

export interface BrowserDiagnosticEvent {
  readonly seq: number;
  readonly tsMs: number;
  readonly iso: string;
  readonly level: BrowserDiagnosticLevel;
  readonly source: string;
  readonly event: string;
  readonly message: string;
  readonly detail?: string;
  repeatCount?: number;
}

const MAX_BROWSER_DIAG_EVENTS = 100;
const DEDUP_WINDOW_MS = 5000;
const FATAL_MEDIAPIPE_GRAPH_RE =
  /UNIMPLEMENTED|No support of const|Calculator::Open|Graph has errors|InferenceCalculator|CONTEXT_LOST|WebGL|failed to create|memory access out of bounds/i;

const diagRing: BrowserDiagnosticEvent[] = [];
let nextDiagSeq = 1;

export function summarizeMediaPipeError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String(err ?? "Unknown inference error");
  // Strip noisy C++ stack trace lines (`=== Source Location Trace: ===` and `third_party/...`)
  const firstMeaningful =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(
        (line) =>
          line.length > 0 &&
          !line.startsWith("===") &&
          !line.startsWith("third_party/") &&
          !line.startsWith("blaze-out/"),
      ) ?? raw.trim();
  const compact = firstMeaningful.replace(/\s+/g, " ");
  return compact.length > 180 ? `${compact.slice(0, 177)}…` : compact || "MediaPipe runtime error";
}

export function isFatalMediaPipeGraphError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return FATAL_MEDIAPIPE_GRAPH_RE.test(raw);
}

export function recordBrowserDiagnosticEvent(params: {
  level: BrowserDiagnosticLevel;
  source: string;
  event: string;
  message: string;
  detail?: string;
  nowMs?: number;
}): BrowserDiagnosticEvent {
  const nowMs = params.nowMs ?? Date.now();
  const last = diagRing[diagRing.length - 1];
  if (
    last &&
    last.level === params.level &&
    last.source === params.source &&
    last.event === params.event &&
    last.message === params.message &&
    nowMs - last.tsMs <= DEDUP_WINDOW_MS
  ) {
    last.repeatCount = (last.repeatCount ?? 1) + 1;
    return last;
  }

  const entry: BrowserDiagnosticEvent = {
    seq: nextDiagSeq++,
    tsMs: nowMs,
    iso: new Date(nowMs).toISOString(),
    level: params.level,
    source: params.source,
    event: params.event,
    message: params.message,
    ...(params.detail ? { detail: params.detail } : {}),
  };
  diagRing.push(entry);
  if (diagRing.length > MAX_BROWSER_DIAG_EVENTS) {
    diagRing.shift();
  }
  return entry;
}

export function getBrowserDiagnosticEvents(limit = 60): readonly BrowserDiagnosticEvent[] {
  if (limit <= 0) return [];
  return diagRing.slice(-limit);
}

export function clearBrowserDiagnosticEvents(): void {
  diagRing.length = 0;
  nextDiagSeq = 1;
}

export type MediaPipeErrorDecision =
  | { readonly action: "fallback-cpu"; readonly reason: string }
  | { readonly action: "trip-breaker"; readonly reason: string }
  | { readonly action: "transient"; readonly reason: string };

export class MediaPipeFailureGuard {
  forceCpu = false;
  private triedCpuFallback = false;
  private consecutiveErrors = 0;

  onSuccess(): void {
    this.consecutiveErrors = 0;
  }

  onRuntimeError(
    pluginId: string,
    delegateLabel: string,
    err: unknown,
  ): MediaPipeErrorDecision {
    this.consecutiveErrors += 1;
    const reason = summarizeMediaPipeError(err);
    const fatal = isFatalMediaPipeGraphError(err);

    if (delegateLabel === "GPU" && !this.triedCpuFallback && (fatal || this.consecutiveErrors >= 2)) {
      this.triedCpuFallback = true;
      this.forceCpu = true;
      this.consecutiveErrors = 0;
      recordBrowserDiagnosticEvent({
        level: "warn",
        source: pluginId,
        event: "gpu_fallback_cpu",
        message: `WebGL delegate failed (${reason}); switching to CPU WASM`,
      });
      return { action: "fallback-cpu", reason };
    }

    if (fatal || this.consecutiveErrors >= 3) {
      recordBrowserDiagnosticEvent({
        level: "error",
        source: pluginId,
        event: "circuit_breaker",
        message: `${pluginId} halted after runtime failure: ${reason}`,
      });
      return { action: "trip-breaker", reason };
    }

    return { action: "transient", reason };
  }

  resetTransient(): void {
    this.consecutiveErrors = 0;
  }

  resetAll(): void {
    this.forceCpu = false;
    this.triedCpuFallback = false;
    this.consecutiveErrors = 0;
  }
}
