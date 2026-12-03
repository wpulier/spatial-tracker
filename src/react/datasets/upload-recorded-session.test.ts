import { afterEach, describe, expect, it, vi } from "vitest";
import type { DualCaptureResult } from "./dual-session-recorder";
import { buildRecordedSessionForm, uploadRecordedSession } from "./upload-recorded-session";

function result(overrides: Partial<DualCaptureResult> = {}): DualCaptureResult {
  return {
    rawBlob: new Blob(["raw-video"], { type: "video/webm" }),
    overlayBlob: new Blob(["overlay-video"], { type: "video/webm" }),
    liveTraceJsonl: '{"seq":1}\n',
    frameCount: 1,
    durationMs: 1000,
    width: 640,
    height: 360,
    flags: [],
    meta: {
      origin: "app-capture",
      schemaId: "hand-4state-v1",
      projectId: "telescope",
      datasetId: "select-dismiss-desk",
      scriptId: "select-dismiss-desk",
      mirrorX: true,
    },
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("uploadRecordedSession", () => {
  it("sends the original video, overlay, live trace and metadata as separate parts", async () => {
    const form = buildRecordedSessionForm(result());
    expect((form.get("raw") as File).name).toBe("raw.webm");
    expect((form.get("overlay") as File).name).toBe("overlay.webm");
    expect((form.get("live_trace") as File).name).toBe("live_trace.jsonl");
    const meta = JSON.parse(await (form.get("meta") as Blob).text());
    expect(meta).toMatchObject({ projectId: "telescope", datasetId: "select-dismiss-desk", mirrorX: true });
  });

  it("sends the screen the person saw as its own part, only when it was captured", () => {
    expect(buildRecordedSessionForm(result()).get("screen")).toBeNull();
    const form = buildRecordedSessionForm(result({ screenBlob: new Blob(["screen-video"], { type: "video/webm" }) }));
    expect((form.get("screen") as File).name).toBe("screen.webm");
  });

  it("returns the vault id the hub filed the clip under", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, summary: { id: "select-dismiss-desk" } }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const up = await uploadRecordedSession("http://127.0.0.1:8770/", result());
    expect(up).toEqual({ ok: true, datasetId: "select-dismiss-desk" });
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8770/api/datasets/ingest", expect.objectContaining({ method: "POST" }));
  });

  it("refuses to upload an empty recording and surfaces hub errors", async () => {
    const empty = await uploadRecordedSession("http://hub", result({ rawBlob: new Blob([]) }));
    expect(empty.ok).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "Ingest failed: disk full" }), { status: 400 })));
    expect(await uploadRecordedSession("http://hub", result())).toEqual({ ok: false, error: "Ingest failed: disk full" });
  });
});
