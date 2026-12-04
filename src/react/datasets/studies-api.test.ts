import { afterEach, describe, expect, it, vi } from "vitest";
import { clipPageUrl, createStudy, fetchStudies, studyPageUrl, toStudyId, defaultRequestChoice, readStudyLink } from "./studies-api";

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

describe("studies-api: projects and footage", () => {
  it("lists every study of a project, and says when the hub predates studies (null)", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, studies: [{ id: "a" }, { id: "b" }] })));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchProjectStudies } = await import("./studies-api");
    expect((await fetchProjectStudies("http://hub/", "telescope"))?.map((s) => s.id)).toEqual(["a", "b"]);
    expect(fetchMock).toHaveBeenCalledWith("http://hub/api/studies?projectId=telescope", { cache: "no-store" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 404 })));
    expect(await fetchProjectStudies("http://hub", "telescope")).toBeNull();
  });

  it("uploads out-of-app footage into a study with its mirror and what was performed", async () => {
    let sent: FormData | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        sent = init?.body as FormData;
        return new Response(JSON.stringify({ ok: true, summary: { id: "two-hands-20261202-120000" } }), { status: 201 });
      }),
    );
    const { addFootageToStudy } = await import("./studies-api");
    const file = new File(["vid"], "phone take.MOV", { type: "video/quicktime" });
    const res = await addFootageToStudy("http://hub", { projectId: "telescope", surface: "motor", study: "two-hands", file, mirrorX: false, performed: { aim: "right-hand" } });
    expect(res).toEqual({ ok: true, datasetId: "two-hands-20261202-120000" });
    const form = sent as unknown as FormData;
    expect((form.get("raw") as File).name).toBe("raw.mov");
    const meta = JSON.parse(await (form.get("meta") as Blob).text());
    expect(meta).toMatchObject({ origin: "external-import", projectId: "telescope", surface: "motor", study: "two-hands", mirrorX: false, performed: { aim: "right-hand" }, title: "phone take" });
  });
});

describe("defaultRequestChoice", () => {
  it("keeps the person's choice while it's open, else picks the only open request, else none", () => {
    expect(defaultRequestChoice([{ id: "r3" }], "")).toBe("r3");
    expect(defaultRequestChoice([{ id: "r3" }, { id: "r4" }], "")).toBe("");
    expect(defaultRequestChoice([{ id: "r3" }, { id: "r4" }], "r4")).toBe("r4");
    expect(defaultRequestChoice([{ id: "r4" }], "r2")).toBe("r4");
    expect(defaultRequestChoice([], "r2")).toBe("");
  });
});

describe("readStudyLink", () => {
  it("reads the study and footage request a link asks for, and ignores anything malformed", () => {
    expect(readStudyLink("?tab=gym&study=tracker/gym/sky-navigation&request=r3")).toEqual({ study: "tracker/gym/sky-navigation", request: "r3" });
    expect(readStudyLink("?tab=gym&study=tracker/gym/sky-navigation")).toEqual({ study: "tracker/gym/sky-navigation", request: null });
    expect(readStudyLink("?study=../../etc&request=r3")).toBeNull();
    expect(readStudyLink("?study=tracker/gym/x&request=<b>")).toEqual({ study: "tracker/gym/x", request: null });
    expect(readStudyLink("?tab=gym")).toBeNull();
  });
});
