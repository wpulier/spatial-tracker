import { describe, expect, it, vi } from "vitest";
import {
  decodeStfdPacket,
  encodeStfdPacket,
  type SpatialBinaryFieldEntry,
} from "./binary-field-codec";
import { SpatialFieldBank } from "./field-bank";

describe("STFD/1 binary field codec & SpatialFieldBank", () => {
  it("round-trips multi-plane r16u/rgb8/r8/rg16f fields with 8-byte alignment and embedded JSON patch", () => {
    const depthData = new Uint16Array([0, 12345, 32768, 65535, 4096, 8192]);
    const normalsData = new Uint8Array([128, 128, 255, 64, 192, 200, 10, 20, 30]); // odd byte length (9) to test 8-byte alignment!
    const alphaData = new Uint8Array([0, 64, 128, 255]);
    const flowData = new Uint16Array([0x3c00, 0xbc00, 0x0000, 0x4000]);

    const entries: SpatialBinaryFieldEntry[] = [
      {
        kind: "normals",
        width: 3,
        height: 1,
        format: "rgb8",
        data: normalsData,
        engineId: "backend:da2-metric-indoor",
      },
      {
        kind: "depth",
        width: 3,
        height: 2,
        format: "r16u",
        data: depthData,
        engineId: "backend:da2-metric-indoor",
        meta: { mode: "metric", nearM: 0.4, farM: 3.8 },
      },
      {
        kind: "segAlpha",
        width: 2,
        height: 2,
        format: "r8",
        data: alphaData,
        engineId: "backend:rvm",
      },
      {
        kind: "flow",
        width: 2,
        height: 1,
        format: "rg16f",
        data: flowData,
        engineId: "backend:opencv-flow-lk",
      },
    ];

    const buf = encodeStfdPacket(entries, {
      frameSeq: 77,
      sourceFrameId: 42,
      captureTsMs: 98765.5,
      patch: { ok: true, activeEngines: { depth: "backend:da2-metric-indoor" } },
    });

    const decoded = decodeStfdPacket(buf);
    expect(decoded.header.v).toBe(1);
    expect(decoded.header.frameSeq).toBe(77);
    expect(decoded.header.sourceFrameId).toBe(42);
    expect(decoded.header.captureTsMs).toBeCloseTo(98765.5, 3);
    expect(decoded.header.patch).toEqual({
      ok: true,
      activeEngines: { depth: "backend:da2-metric-indoor" },
    });

    // Every descriptor offset must be 8-byte aligned
    for (const d of decoded.header.fields) {
      expect(d.offset % 8).toBe(0);
    }

    expect(decoded.fields).toHaveLength(4);
    expect(decoded.fields[0].kind).toBe("normals");
    expect(Array.from(decoded.fields[0].data)).toEqual(Array.from(normalsData));

    expect(decoded.fields[1].kind).toBe("depth");
    expect(decoded.fields[1].data).toBeInstanceOf(Uint16Array);
    expect(Array.from(decoded.fields[1].data)).toEqual(Array.from(depthData));
    expect(decoded.fields[1].meta).toEqual({ mode: "metric", nearM: 0.4, farM: 3.8 });

    expect(decoded.fields[2].kind).toBe("segAlpha");
    expect(Array.from(decoded.fields[2].data)).toEqual(Array.from(alphaData));

    expect(decoded.fields[3].kind).toBe("flow");
    expect(decoded.fields[3].data).toBeInstanceOf(Uint16Array);
    expect(Array.from(decoded.fields[3].data)).toEqual(Array.from(flowData));
  });

  it("tracks monotonic versions and notifies listeners in SpatialFieldBank", () => {
    const bank = new SpatialFieldBank();
    const seen: string[] = [];
    const unsub = bank.subscribe((entry) => {
      seen.push(`${entry.kind}:v${entry.version}`);
    });

    expect(bank.listenerCount()).toBe(1);
    expect(bank.getVersion("depth")).toBe(0);

    bank.put({
      kind: "depth",
      width: 2,
      height: 2,
      format: "r16u",
      data: new Uint16Array([1, 2, 3, 4]),
      sourceFrameId: 10,
    });
    bank.put({
      kind: "depth",
      width: 2,
      height: 2,
      format: "r16u",
      data: new Uint16Array([5, 6, 7, 8]),
      sourceFrameId: 11,
    });

    expect(bank.getVersion("depth")).toBe(2);
    expect(bank.get("depth")?.sourceFrameId).toBe(11);
    expect(seen).toEqual(["depth:v1", "depth:v2"]);

    unsub();
    expect(bank.listenerCount()).toBe(0);
    bank.clear();
    expect(bank.get("depth")).toBeNull();
    // Versions stay monotonic even after clear so GPU upload caches never collide
    expect(bank.getVersion("depth")).toBe(2);
  });

  it("rejects corrupted magic bytes and truncated buffers", () => {
    expect(() => decodeStfdPacket(new Uint8Array([1, 2, 3]))).toThrow();
    const bad = new Uint8Array(24);
    bad.set([0x42, 0x41, 0x44, 0x21], 0);
    expect(() => decodeStfdPacket(bad)).toThrow(/magic/i);
    const fn = vi.fn();
    expect(fn).not.toHaveBeenCalled();
  });
});
