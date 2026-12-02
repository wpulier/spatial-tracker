import { afterEach, describe, expect, it, vi } from "vitest";
import { clipPageUrl, createStudy, fetchStudies, studyPageUrl, toStudyId } from "./studies-api";

afterEach(() => vi.unstubAllGlobals());

describe("studies-api", () => {
  it("lists one app screen's studies and treats an older hub as having none", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, studies: [{ id: "select-dismiss", openRequests: [{ id: "r1", ask: "20 s" }] }] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const list = await fetchStudies("http://127.0.0.1:8770/", { projectId: "telescope", surface: "motor" });
    expect(list[0].openRequests[0].id).toBe("r1");
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8770/api/studies?projectId=telescope&surface=motor", { cache: "no-store" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    expect(await fetchStudies("http://hub", { projectId: "telescope", surface: "motor" })).toEqual([]);
  });

  it("creates a study and reports the hub's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "already exists" }), { status: 409 })));
    expect(await createStudy("http://hub", { projectId: "telescope", surface: "motor", id: "x", question: "q" })).toEqual({
      ok: false,
      error: "already exists",
    });
  });

  it("builds ids and page links", () => {
    expect(toStudyId("Two hands, ONE cursor!")).toBe("two-hands-one-cursor");
    expect(studyPageUrl("http://hub/", { projectId: "telescope", surface: "motor", id: "a" })).toBe("http://hub/api/studies/telescope/motor/a/index.html");
    expect(clipPageUrl("http://hub", "a b")).toBe("http://hub/api/datasets/a%20b/page");
  });
});
