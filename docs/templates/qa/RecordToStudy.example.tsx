"use client";
/**
 * Minimal Record control for any app built on the tracker: pick a QA study, record, and the clip
 * lands in that study on the hub (original video, overlay, live trace and metadata as separate files).
 * Copy into the app and adapt the styling. docs/QA_STUDIES.md › Adding QA to a new project.
 */
import { useEffect, useState } from "react";
import { fetchStudies, useSessionRecorder, type StudySummary } from "@spatial-tracker/sdk/capture";
import { useSpatialTracker } from "@spatial-tracker/sdk/provider";

const PROJECT_ID = "my-app";
const SURFACE = "main";

export function RecordToStudy() {
  const tracker = useSpatialTracker();
  const [studies, setStudies] = useState<StudySummary[]>([]);
  const [study, setStudy] = useState("");
  useEffect(() => {
    if (!tracker.serviceConnected) return;
    fetchStudies(tracker.serviceUrl, { projectId: PROJECT_ID, surface: SURFACE }).then((list) => {
      setStudies(list);
      setStudy((cur) => cur || list[0]?.id || "");
    });
  }, [tracker.serviceConnected, tracker.serviceUrl]);

  const rec = useSessionRecorder({
    channel: tracker.channel,
    serviceUrl: tracker.serviceUrl,
    previewSource: tracker.previewSource,
    mirrorX: tracker.config.calibration.mirrorX,
    buildMeta: () => ({
      origin: "app-capture",
      schemaId: "hand-4state-v1",
      projectId: PROJECT_ID,
      surface: SURFACE,
      ...(study ? { study } : {}),
      app: { name: PROJECT_ID },
      recordedFrom: String(tracker.config.sourceKind),
    }),
  });

  return (
    <div>
      <select value={study} onChange={(e) => setStudy(e.target.value)} disabled={rec.recording || rec.saving}>
        {studies.map((s) => (
          <option key={s.id} value={s.id}>
            {s.title || s.id}
          </option>
        ))}
      </select>
      {rec.recording ? (
        <button onClick={() => void rec.stop()}>Stop {Math.floor(rec.elapsedMs / 1000)}s</button>
      ) : (
        <button onClick={rec.start} disabled={!tracker.running || rec.saving}>
          Record
        </button>
      )}
      {rec.savedDatasetId && <p>Saved {rec.savedDatasetId}. Label it on {tracker.serviceUrl}/api/datasets/{rec.savedDatasetId}/label</p>}
      {rec.error && <p>{rec.error}</p>}
    </div>
  );
}
