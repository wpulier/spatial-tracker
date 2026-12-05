"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { SpatialProjectManifest } from "../core/projects-store";
import type { BrowserRouterAssetOptions } from "../processors/browser-router";
import { DEFAULT_TRACKER_SERVICE_URL } from "../protocol";
import type {
  DomainCoverageEntry,
  FlightRecorderSample,
  MisfireFlightSnapshot,
  SpatialSubjectSummaryPill,
  SpatialTrackerTelemetrySummary,
} from "../runtime/frame-pipeline";
import type { HubControlEvent, HubControlTransportKind } from "../runtime/hub-control-client";
import type { ServiceConnectionState } from "../runtime/service-bridge";
import type {
  BackendHardwareBenchResult,
  TrackerStoreActions,
  TrackerStoreState,
} from "../runtime/controllers/types";
import { TrackerStore } from "../runtime/tracker-store";

export type {
  BackendHardwareBenchResult,
  DomainCoverageEntry,
  FlightRecorderSample,
  HubControlEvent,
  HubControlTransportKind,
  MisfireFlightSnapshot,
  ServiceConnectionState,
  SpatialSubjectSummaryPill,
  SpatialTrackerTelemetrySummary,
  TrackerStoreActions,
  TrackerStoreState,
};

export type SpatialTrackerContextValue = TrackerStoreState & TrackerStoreActions;

const SpatialTrackerContext = createContext<SpatialTrackerContextValue | null>(null);
const SpatialTrackerActionsContext = createContext<TrackerStoreActions | null>(null);

export interface SpatialTrackerProviderProps {
  children: ReactNode;
  /** Optional declarative manifest identifying this host project to Tracker's Powering hub */
  project?: SpatialProjectManifest;
  signalingUrl?: string;
  phoneJoinPath?: string;
  /** Route Phone QR WebRTC signaling through the `:8770` Hub (`/api/camera-room` + `/studio/?mode=phone`) */
  useHubSignaling?: boolean;
  /** Hub base URL (default `http://127.0.0.1:8770`). Pass `null` for standalone browser-only mode with zero localhost probing. */
  serviceUrl?: string | null;
  bridgeLifecycleUrl?: string;
  assets?: BrowserRouterAssetOptions;
}

/**
 * Thin React 19 / Next.js 16 SSR-safe adapter over the headless `TrackerStore`.
 *
 * - Subscribes via `useSyncExternalStore(store.subscribe, store.getState, store.getServerState)`
 *   with a strictly referentially stable `getServerState()`.
 * - Exposes `SpatialTrackerActionsContext` (`useSpatialTrackerActions`) with 100% referentially
 *   stable action handles completely decoupled from 5Hz telemetry ticks.
 * - Preserves full backwards compatibility for `useSpatialTracker()` and `useOptionalSpatialTracker()`.
 */
export function SpatialTrackerProvider({
  children,
  project,
  signalingUrl,
  phoneJoinPath,
  useHubSignaling = false,
  serviceUrl = DEFAULT_TRACKER_SERVICE_URL,
  bridgeLifecycleUrl = "/api/tracker/camera-bridge",
  assets,
}: SpatialTrackerProviderProps) {
  const isStandalone = serviceUrl === null;
  const cleanServiceBase = (serviceUrl ?? "").replace(/\/+$/, "");
  const resolvedSignalingUrl =
    signalingUrl ?? (!isStandalone && useHubSignaling ? `${cleanServiceBase}/api/camera-room` : "/api/tracker/camera-room");
  const resolvedPhoneJoinPath =
    phoneJoinPath ?? (!isStandalone && useHubSignaling ? `${cleanServiceBase}/studio/?mode=phone` : "/tracker/phone");

  const store = useMemo(
    () =>
      new TrackerStore({
        project,
        signalingUrl: resolvedSignalingUrl,
        phoneJoinPath: resolvedPhoneJoinPath,
        serviceUrl,
        bridgeLifecycleUrl,
        assets,
      }),
    // Project manifest changes sync cleanly in-place via updateProjectManifest() without recreating the pipeline
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [serviceUrl, bridgeLifecycleUrl, resolvedSignalingUrl, resolvedPhoneJoinPath, assets],
  );

  useEffect(() => {
    store.updateProjectManifest(project);
  }, [store, project]);

  useEffect(() => {
    store.mount();
    return () => {
      store.unmount();
    };
  }, [store]);

  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerState);
  const value = useMemo<SpatialTrackerContextValue>(
    () => ({ ...state, ...store.actions }),
    [state, store.actions],
  );

  return (
    <SpatialTrackerActionsContext.Provider value={store.actions}>
      <SpatialTrackerContext.Provider value={value}>{children}</SpatialTrackerContext.Provider>
    </SpatialTrackerActionsContext.Provider>
  );
}

export function useSpatialTracker(): SpatialTrackerContextValue {
  const ctx = useContext(SpatialTrackerContext);
  if (!ctx) {
    throw new Error("useSpatialTracker must be used inside <SpatialTrackerProvider />");
  }
  return ctx;
}

export function useOptionalSpatialTracker(): SpatialTrackerContextValue | null {
  return useContext(SpatialTrackerContext);
}

/**
 * Referentially stable action handles decoupled from reactive state / 5Hz telemetry ticks.
 * Components that only trigger tracker actions can use this hook to avoid telemetry re-renders.
 */
export function useSpatialTrackerActions(): TrackerStoreActions {
  const ctx = useContext(SpatialTrackerActionsContext);
  if (!ctx) {
    throw new Error("useSpatialTrackerActions must be used inside <SpatialTrackerProvider />");
  }
  return ctx;
}

export function useOptionalSpatialTrackerActions(): TrackerStoreActions | null {
  return useContext(SpatialTrackerActionsContext);
}
