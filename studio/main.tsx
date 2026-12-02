import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./studio.css";
import { SpatialTrackerProvider } from "../src/provider";
import { SpatialTrackerPhoneSender } from "../src/phone";
import { SpatialTrackerStudio } from "../src/react/SpatialTrackerStudio";

/**
 * Standalone Spatial Tracker Studio host entry.
 *
 * Served either:
 * - Directly by the `:8770` Local Router at `http://127.0.0.1:8770/studio/` (built static bundle)
 * - Or via Vite HMR on `:8775` (`make tracker-studio`) for Studio development.
 * - Also hosts the universal Phone QR WebRTC camera sender at `?mode=phone&r=<CODE>`.
 *
 * Zero coupling to any downstream project — manages Tracker Global Defaults AND
 * every registered independent project via the `Powering` tab.
 */
function resolveServiceUrl(): string {
  if (typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search).get("service");
    if (q) return q;
    // When served statically from `:8770/studio/`, talk straight back to the same origin
    if (window.location.pathname.startsWith("/studio")) {
      return window.location.origin;
    }
  }
  return "http://127.0.0.1:8770";
}

const searchParams =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
const isPhoneSenderMode = searchParams?.get("mode") === "phone";
const initialRoomCode = searchParams?.get("r") ?? searchParams?.get("room") ?? "";
const serviceBase = resolveServiceUrl().replace(/\/+$/, "");

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      {isPhoneSenderMode ? (
        <SpatialTrackerPhoneSender
          signalingUrl={`${serviceBase}/api/camera-room`}
          initialRoomCode={initialRoomCode}
        />
      ) : (
        <SpatialTrackerProvider serviceUrl={serviceBase} useHubSignaling>
          <SpatialTrackerStudio />
        </SpatialTrackerProvider>
      )}
    </StrictMode>,
  );
}
