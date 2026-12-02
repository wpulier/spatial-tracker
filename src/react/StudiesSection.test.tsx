// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const trackerState = { serviceConnected: true, serviceUrl: "http://hub", qaRevision: 0 };
vi.mock("./provider", () => ({ useSpatialTracker: () => trackerState }));

import { StudiesSection } from "./StudiesSection";

const studies = [
  {
    projectId: "telescope",
    surface: "motor",
    id: "select-dismiss",
    title: "Nail select and dismiss",
    question: "Does a deliberate pinch select every time?",
    counts: { VALID: 1, INCOMPLETE: 1, INVALID: 0 },
    clipCount: 2,
    openRequests: [{ id: "r2", ask: "60 s of near-misses" }],
    experimentCount: 0,
    labelKinds: ["select", "dismiss"],
    readiness: { state: "ready", label: "Ready for QA", next: "Run experiments.", goldClips: 1, best: { runId: "replay-defaults", mean: 84, grade: "B" }, asRecorded: { mean: 40, grade: "F" } },
    clips: [
      { id: "sd-1", title: "desk take", status: "VALID", chip: "GOLD", asRecordedGrade: "F" },
      { id: "sd-2", title: "standing take", status: "INCOMPLETE", chip: "RAW", asRecordedGrade: null },
    ],
  },
  {
    projectId: "telescope",
    surface: "motor",
    id: "two-hands-one-cursor",
    title: "Two hands, one cursor",
    question: "Which hand aims?",
    counts: { VALID: 0, INCOMPLETE: 0, INVALID: 0 },
    clipCount: 0,
    openRequests: [],
    experimentCount: 0,
    labelKinds: ["aim_left", "aim_right"],
    readiness: { state: "empty", label: "Empty", next: "Record footage into it.", goldClips: 0, best: null, asRecorded: null },
    clips: [],
  },
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function render(fetchImpl: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(fetchImpl));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<StudiesSection projectId="telescope" />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

describe("Studio › Powering › QA studies", () => {
  it("shows each study's readiness, footage counts and grades, with a link to its review page", async () => {
    const el = await render(async () => new Response(JSON.stringify({ ok: true, studies })));
    const row = el.querySelector('[data-testid="study-row-select-dismiss"]')!;
    expect(row.textContent).toContain("Ready for QA");
    expect(row.textContent).toContain("1 gold · 1 not gold yet");
    expect(row.textContent).toContain("Best B (84) · As recorded F (40)");
    expect(row.querySelector("a")?.getAttribute("href")).toBe("http://hub/api/studies/telescope/motor/select-dismiss/index.html");
    expect(el.querySelector('[data-testid="study-row-two-hands-one-cursor"]')!.textContent).toContain("Empty");
  });

  it("expands to the footage: gold clips have no labelling link, raw ones do, plus the open requests", async () => {
    const el = await render(async () => new Response(JSON.stringify({ ok: true, studies })));
    const toggle = el.querySelector('[data-testid="study-row-select-dismiss"] button[aria-label="Show footage"]') as HTMLButtonElement;
    await act(async () => toggle.click());
    const row = el.querySelector('[data-testid="study-row-select-dismiss"]')!;
    const labelLinks = [...row.querySelectorAll("a")].filter((a) => a.textContent === "Label").map((a) => a.getAttribute("href"));
    expect(labelLinks).toEqual(["http://hub/api/datasets/sd-2/label"]);
    expect(row.textContent).toContain("60 s of near-misses");
    expect(row.textContent).toContain("Add footage recorded outside the app");
  });

  it("says so when the hub predates studies", async () => {
    const el = await render(async () => new Response("not found", { status: 404 }));
    expect(el.textContent).toContain("This hub predates QA studies");
  });
});
