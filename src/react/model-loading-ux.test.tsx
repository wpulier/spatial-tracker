// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCategory } from "../core/registry";
import type { CategoryRoutingStatus, RouterEngineDescriptor } from "../protocol";
import { ModelTransitionOverlay } from "./ModelTransitionOverlay";
import { SandboxCategoryRow, type SandboxCategoryRowProps } from "./SandboxCategoryRow";
import type { SpatialTrackerContextValue } from "./provider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockTrackerCtx: Partial<SpatialTrackerContextValue> = {};

vi.mock("./provider", () => ({
  useSpatialTracker: () => mockTrackerCtx,
}));

const HANDS_CAT = getCategory("hands")!;
const DEPTH_CAT = getCategory("depth")!;

const ENGINES: RouterEngineDescriptor[] = [
  {
    id: "backend:apple-vision-hands",
    label: "Apple Vision Hands",
    shortLabel: "Apple Vision",
    modality: "hands",
    runtime: "apple-vision-ane",
    runtimeTag: "ANE",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Live on ANE",
    lane: "fast-60hz",
    notes: "Apple Vision Hands",
  },
  {
    id: "backend:da2-coreml",
    label: "Depth Anything V2 CoreML",
    shortLabel: "DA2 CoreML",
    modality: "depth",
    runtime: "coreml-native",
    runtimeTag: "CoreML",
    location: "backend",
    available: false,
    status: "downloadable",
    statusDetail: "Missing DepthAnythingV2SmallF16.mlpackage",
    lane: "fast-60hz",
    notes: "DA2 CoreML",
  },
  {
    id: "backend:da2-metric-indoor",
    label: "Depth Anything V2 Metric Indoor",
    shortLabel: "DA2 Metric",
    modality: "depth",
    runtime: "coreml-ep",
    runtimeTag: "MPS",
    location: "backend",
    available: true,
    status: "ready",
    statusDetail: "Ready on MPS",
    lane: "slow-3hz",
    notes: "DA2 Metric",
  },
  {
    id: "custom-detector:desk-mug-v1",
    label: "Desk Mug Detector",
    shortLabel: "Desk Mug",
    modality: "depth",
    runtime: "external",
    runtimeTag: "Custom",
    location: "external",
    available: false,
    status: "needs-setup",
    statusDetail: "Custom ONNX artifact not found",
    lane: "medium-25hz",
    notes: "Custom detector",
  },
];

function makeRowProps(overrides: Partial<SandboxCategoryRowProps> = {}): SandboxCategoryRowProps {
  return {
    category: HANDS_CAT,
    enabled: true,
    modelId: "backend:apple-vision-hands",
    savedDefaultId: "backend:apple-vision-hands",
    options: ENGINES.filter((e) => e.modality === "hands"),
    engines: ENGINES,
    status: undefined,
    running: true,
    serviceConnected: true,
    serviceState: "online",
    bridgeLocalSupported: true,
    bridgeStarting: false,
    installingModelKey: null,
    effectiveStackMode: "solo",
    getLatestSlot: () => ({ enabled: true, primaryEngineId: "backend:apple-vision-hands" }),
    onToggleRow: vi.fn(),
    onSolo: vi.fn(),
    onSwitchModel: vi.fn(),
    onOpenTune: vi.fn(),
    onSaveDefault: vi.fn(),
    onInstallDownloadKey: vi.fn(async () => ({ ok: true })),
    onStartLocalService: vi.fn(),
    onRetryModel: vi.fn(),
    onOpenHardwareModal: vi.fn(),
    ...overrides,
  };
}

describe("Model Toggle & Loading UX (SandboxCategoryRow + ModelTransitionOverlay)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("shows 0ms row shimmer rail + phase copy on toggle, pulses emerald on first frame, and settles cleanly", async () => {
    const switchingStatus: CategoryRoutingStatus = {
      requestedModelId: "backend:apple-vision-hands",
      actualModelId: null,
      runtimeTag: "ANE",
      state: "switching",
      epoch: 1,
      framesFromModel: 0,
      latencyMs: null,
      reason: "Switching model…",
    };

    await act(async () => {
      root.render(<SandboxCategoryRow {...makeRowProps({ status: switchingStatus })} />);
    });

    expect(container.querySelector('[data-testid="row-loading-rail-hands"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="row-loading-detail-hands"]')?.textContent).toBe(
      "Warming ANE…",
    );

    // First real frame arrives
    const liveStatus: CategoryRoutingStatus = {
      requestedModelId: "backend:apple-vision-hands",
      actualModelId: "backend:apple-vision-hands",
      runtimeTag: "ANE",
      state: "live",
      epoch: 1,
      framesFromModel: 1,
      latencyMs: 7.4,
    };

    await act(async () => {
      root.render(<SandboxCategoryRow {...makeRowProps({ status: liveStatus })} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });

    expect(container.querySelector('[data-testid="row-loading-rail-hands"]')).toBeNull();
    expect(container.querySelector('[data-testid="row-live-confirmed-hands"]')?.textContent).toContain(
      "7 ms",
    );

    // After 450ms ready pulse, settles quietly into steady live
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(container.querySelector('[data-testid="row-live-confirmed-hands"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="sandbox-cat-row-hands"]')?.getAttribute("data-row-state"),
    ).toBe("live");
  });

  it("surfaces First-run compile hint after 2.5s on worker-heavy models and cancels cleanly when toggled OFF", async () => {
    const warmingStatus: CategoryRoutingStatus = {
      requestedModelId: "backend:da2-metric-indoor",
      actualModelId: null,
      runtimeTag: "MPS",
      state: "warming",
      epoch: 2,
      framesFromModel: 0,
      latencyMs: null,
    };
    const depthOpts = ENGINES.filter((e) => e.modality === "depth");

    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "backend:da2-metric-indoor",
            savedDefaultId: "backend:da2-metric-indoor",
            options: depthOpts,
            status: warmingStatus,
          })}
        />,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(2600);
    });

    expect(container.querySelector('[data-testid="row-loading-detail-depth"]')?.textContent).toBe(
      "First-run compile · cached after load",
    );
    expect(container.querySelector('[data-testid="row-loading-status-depth"]')?.textContent).toContain(
      "2.",
    );

    // Toggling OFF mid-load clears shimmer rail immediately with zero orphaned spinners
    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            enabled: false,
            modelId: "backend:da2-metric-indoor",
            savedDefaultId: "backend:da2-metric-indoor",
            options: depthOpts,
            status: undefined,
          })}
        />,
      );
      vi.advanceTimersByTime(20);
    });

    expect(container.querySelector('[data-testid="row-loading-rail-depth"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="sandbox-cat-row-depth"]')?.getAttribute("data-row-state"),
    ).toBe("off");
  });

  it("handles inline 1-click Download (~48 MB), global concurrency lock, mid-download switch guard, and custom-model exclusion", async () => {
    const depthOpts = ENGINES.filter((e) => e.modality === "depth");
    const setupStatus: CategoryRoutingStatus = {
      requestedModelId: "backend:da2-coreml",
      actualModelId: null,
      runtimeTag: "CoreML",
      state: "unavailable",
      unavailableKind: "setup-required",
      epoch: 1,
      framesFromModel: 0,
      latencyMs: null,
      reason: "Missing weights",
    };

    // 1. Concurrency lock: another download in progress disables this row's Download button
    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "backend:da2-coreml",
            savedDefaultId: "backend:da2-coreml",
            options: depthOpts,
            status: setupStatus,
            installingModelKey: "rvm-mobilenetv3",
          })}
        />,
      );
    });

    const lockedBtn = container.querySelector(
      '[data-testid="row-download-btn-depth"]',
    ) as HTMLButtonElement | null;
    expect(lockedBtn).not.toBeNull();
    expect(lockedBtn?.disabled).toBe(true);
    expect(container.textContent).toContain("Download queued…");

    // 2. Active download -> auto-retries when user stays on the same model
    let resolveDl!: (val: { ok: boolean }) => void;
    const onInstall = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((res) => {
          resolveDl = res;
        }),
    );
    const onRetry = vi.fn();
    let liveSlot: { enabled: boolean; primaryEngineId: string } = {
      enabled: true,
      primaryEngineId: "backend:da2-coreml",
    };

    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "backend:da2-coreml",
            savedDefaultId: "backend:da2-coreml",
            options: depthOpts,
            status: setupStatus,
            installingModelKey: null,
            getLatestSlot: () => liveSlot,
            onInstallDownloadKey: onInstall,
            onRetryModel: onRetry,
          })}
        />,
      );
    });

    const dlBtn = container.querySelector(
      '[data-testid="row-download-btn-depth"]',
    ) as HTMLButtonElement;
    expect(dlBtn.disabled).toBe(false);
    expect(dlBtn.textContent).toContain("Download (~48 MB)");

    await act(async () => {
      dlBtn.click();
    });
    expect(onInstall).toHaveBeenCalledWith("da2-coreml");

    // Simulate global installingModelKey synced while downloading
    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "backend:da2-coreml",
            savedDefaultId: "backend:da2-coreml",
            options: depthOpts,
            status: setupStatus,
            installingModelKey: "da2-coreml",
            getLatestSlot: () => liveSlot,
            onInstallDownloadKey: onInstall,
            onRetryModel: onRetry,
          })}
        />,
      );
    });
    expect(container.querySelector('[data-testid="row-loading-rail-depth"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="row-loading-detail-depth"]')?.textContent).toBe(
      "Downloading ~48 MB weights…",
    );

    await act(async () => {
      resolveDl({ ok: true });
      await Promise.resolve();
    });
    expect(onRetry).toHaveBeenCalledWith("depth", "backend:da2-coreml");

    // 3. Mid-download switch guard: switching away before resolution must NOT call onRetry
    const onRetryGuarded = vi.fn();
    let resolveDl2!: (val: { ok: boolean }) => void;
    const onInstall2 = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((res) => {
          resolveDl2 = res;
        }),
    );
    liveSlot = { enabled: true, primaryEngineId: "backend:da2-coreml" };

    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "backend:da2-coreml",
            savedDefaultId: "backend:da2-coreml",
            options: depthOpts,
            status: setupStatus,
            installingModelKey: null,
            getLatestSlot: () => liveSlot,
            onInstallDownloadKey: onInstall2,
            onRetryModel: onRetryGuarded,
          })}
        />,
      );
    });
    const dlBtn2 = container.querySelector(
      '[data-testid="row-download-btn-depth"]',
    ) as HTMLButtonElement;
    await act(async () => {
      dlBtn2.click();
    });
    // User switches to a different model mid-download
    liveSlot = { enabled: true, primaryEngineId: "backend:da2-metric-indoor" };
    await act(async () => {
      resolveDl2({ ok: true });
      await Promise.resolve();
    });
    expect(onRetryGuarded).not.toHaveBeenCalled();

    // 4. Local custom-trained model NEVER renders a Download button
    await act(async () => {
      root.render(
        <SandboxCategoryRow
          {...makeRowProps({
            category: DEPTH_CAT,
            modelId: "custom-detector:desk-mug-v1",
            savedDefaultId: "backend:da2-coreml",
            options: depthOpts,
            status: {
              ...setupStatus,
              requestedModelId: "custom-detector:desk-mug-v1",
              reason: "Custom ONNX artifact not found",
            },
          })}
        />,
      );
    });
    expect(container.querySelector('[data-testid="row-download-btn-depth"]')).toBeNull();
    expect(container.textContent).toContain("Setup…");
  });

  it("enforces ModelTransitionOverlay 160ms anti-flicker grace while showing Reconnecting at 0ms", async () => {
    const makeCtx = (
      status: CategoryRoutingStatus,
      serviceState: "online" | "reconnecting" = "online",
    ): Partial<SpatialTrackerContextValue> => ({
      running: true,
      serviceState,
      serviceConnected: serviceState === "online",
      bridgeLocalSupported: true,
      bridgeStarting: false,
      groundingLoading: false,
      scene3dLoading: false,
      vlmLoading: false,
      engines: ENGINES,
      config: {
        router: {
          hands: { enabled: true, primaryEngineId: status.requestedModelId },
        },
        calibration: { darkRoomBoost: false },
      } as unknown as SpatialTrackerContextValue["config"],
      summary: {
        routingStatus: { hands: status },
      } as unknown as SpatialTrackerContextValue["summary"],
      startLocalService: vi.fn(),
      retryCategoryModel: vi.fn(),
    });

    // Fast swap (< 160ms): stage overlay stays completely hidden AND skips live-confirmed flash
    mockTrackerCtx = makeCtx({
      requestedModelId: "backend:apple-vision-hands",
      actualModelId: null,
      runtimeTag: "ANE",
      state: "switching",
      epoch: 1,
      framesFromModel: 0,
      latencyMs: null,
    });
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(80);
    });
    expect(container.querySelector('[data-testid="model-transition-overlay"]')).toBeNull();

    mockTrackerCtx = makeCtx({
      requestedModelId: "backend:apple-vision-hands",
      actualModelId: "backend:apple-vision-hands",
      runtimeTag: "ANE",
      state: "live",
      epoch: 1,
      framesFromModel: 1,
      latencyMs: 8,
    });
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(container.querySelector('[data-testid="model-transition-overlay"]')).toBeNull();

    // Slow swap (> 160ms) with frequent telemetry object re-renders: stage rail + pill appears cleanly!
    const makeSlowStatus = (): CategoryRoutingStatus => ({
      requestedModelId: "backend:da2-metric-indoor",
      actualModelId: null,
      runtimeTag: "MPS",
      state: "warming",
      epoch: 2,
      framesFromModel: 0,
      latencyMs: null,
    });
    mockTrackerCtx = makeCtx(makeSlowStatus());
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    // Simulate 60fps / 50ms telemetry churn during grace window -> must NOT reset grace timer!
    for (let i = 0; i < 4; i++) {
      mockTrackerCtx = makeCtx(makeSlowStatus());
      await act(async () => {
        root.render(<ModelTransitionOverlay categories={["hands"]} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(50);
      });
    }
    expect(container.querySelector('[data-testid="stage-loading-rail"]')).not.toBeNull();
    expect(
      container
        .querySelector('[data-testid="model-transition-overlay"]')
        ?.getAttribute("data-transition-state"),
    ).toBe("warming");

    // Advance past 2.5s to verify First-run compile stage hint
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(container.textContent).toContain("First-run compile");

    // Lands in live -> shows live-confirmed pill for 500ms even across fresh live frames, then hides
    mockTrackerCtx = makeCtx({
      requestedModelId: "backend:da2-metric-indoor",
      actualModelId: "backend:da2-metric-indoor",
      runtimeTag: "MPS",
      state: "live",
      epoch: 2,
      framesFromModel: 1,
      latencyMs: 31,
    });
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    const landed = container.querySelector('[data-testid="model-transition-overlay"]');
    expect(landed?.getAttribute("data-transition-state")).toBe("live-confirmed");
    expect(landed?.textContent).toContain("31ms");

    // Frame #2 arrives 30ms later -> must NOT cancel or extend the 500ms live-confirmed timer
    mockTrackerCtx = makeCtx({
      requestedModelId: "backend:da2-metric-indoor",
      actualModelId: "backend:da2-metric-indoor",
      runtimeTag: "MPS",
      state: "live",
      epoch: 2,
      framesFromModel: 2,
      latencyMs: 29,
    });
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(520);
    });
    expect(container.querySelector('[data-testid="model-transition-overlay"]')).toBeNull();

    // Reconnecting bypasses 160ms grace and renders immediately at 0ms
    mockTrackerCtx = makeCtx(
      {
        requestedModelId: "backend:apple-vision-hands",
        actualModelId: null,
        runtimeTag: "ANE",
        state: "warming",
        epoch: 3,
        framesFromModel: 0,
        latencyMs: null,
      },
      "reconnecting",
    );
    await act(async () => {
      root.render(<ModelTransitionOverlay categories={["hands"]} />);
    });
    expect(container.textContent).toContain("Reconnecting Apple Vision");
  });
});
