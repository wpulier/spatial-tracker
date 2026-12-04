/**
 * Sends one finished recording to the hub's dataset vault (`POST /api/datasets/ingest`).
 *
 * The original video (`raw`), the composited overlay, the live trace and the session metadata
 * travel as separate parts and land as separate files in `untagged/<id>/`. Labels are drafted
 * later from the original video alone; the overlay and trace are for comparison afterwards.
 */
import type { DualCaptureResult } from "./dual-session-recorder";

export interface UploadRecordedSessionResult {
  ok: boolean;
  datasetId?: string;
  error?: string;
}

export function buildRecordedSessionForm(result: DualCaptureResult): FormData {
  const ext = result.rawBlob.type.includes("mp4") ? "mp4" : "webm";
  const form = new FormData();
  form.append("meta", new Blob([JSON.stringify(result.meta)], { type: "application/json" }), "session_meta.json");
  form.append("raw", result.rawBlob, `raw.${ext}`);
  if (result.overlayBlob.size > 0) form.append("overlay", result.overlayBlob, `overlay.${ext}`);
  if (result.screenBlob && result.screenBlob.size > 0) {
    form.append("screen", result.screenBlob, `screen.${result.screenBlob.type.includes("mp4") ? "mp4" : "webm"}`);
  }
  if (result.liveTraceJsonl.trim().length > 0) {
    form.append("live_trace", new Blob([result.liveTraceJsonl], { type: "application/x-ndjson" }), "live_trace.jsonl");
  }
  if (result.engineTape && result.engineTape.blob.size > 0) {
    form.append("engine_tape", result.engineTape.blob, result.engineTape.gzip ? "engine_tape.jsonl.gz" : "engine_tape.jsonl");
  }
  return form;
}

export async function uploadRecordedSession(
  serviceUrl: string,
  result: DualCaptureResult,
): Promise<UploadRecordedSessionResult> {
  if (result.rawBlob.size === 0) {
    return { ok: false, error: "The recording has no video (camera not ready?). Nothing was uploaded." };
  }
  try {
    const res = await fetch(`${serviceUrl.replace(/\/+$/, "")}/api/datasets/ingest`, {
      method: "POST",
      body: buildRecordedSessionForm(result),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; summary?: { id?: string }; error?: string };
    if (!res.ok || !body.ok || !body.summary?.id) {
      return { ok: false, error: body.error || `Hub upload failed (HTTP ${res.status})` };
    }
    return { ok: true, datasetId: body.summary.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Hub upload failed" };
  }
}
