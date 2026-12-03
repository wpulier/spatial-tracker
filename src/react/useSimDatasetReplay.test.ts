import { describe, expect, it } from "vitest";
import { parseSimDatasetQuery } from "./useSimDatasetReplay";

describe("parseSimDatasetQuery", () => {
  it("returns null when simDataset query parameter is absent", () => {
    expect(parseSimDatasetQuery("", "http://127.0.0.1:8770")).toBeNull();
    expect(parseSimDatasetQuery("?foo=bar", "http://127.0.0.1:8770")).toBeNull();
  });

  it("parses clipId, mirror, loop, speed, and encodes the hub playback URL", () => {
    const parsed = parseSimDatasetQuery(
      "?simDataset=clip%2001&mirror=1&loop=1&speed=0.5&autoplay=0",
      "http://127.0.0.1:8770/",
    );
    expect(parsed).toEqual({
      clipId: "clip 01",
      mirror: true,
      loop: true,
      autoplay: false,
      speed: 0.5,
      mediaUrl: "http://127.0.0.1:8770/api/datasets/clip%2001/files/playback.mp4",
    });
  });

  it("uses sensible defaults for minimal ?simDataset=clip-id queries", () => {
    const parsed = parseSimDatasetQuery("?simDataset=IMG_7850", "http://127.0.0.1:8770");
    expect(parsed).toEqual({
      clipId: "IMG_7850",
      mirror: null,
      loop: false,
      autoplay: true,
      speed: 1,
      mediaUrl: "http://127.0.0.1:8770/api/datasets/IMG_7850/files/playback.mp4",
    });
  });
});
