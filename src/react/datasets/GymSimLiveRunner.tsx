"use client";

/**
 * Gym sim-live: play a study clip through the Studio Gym as if it were the camera, and store what the
 * Gym did as a `sim-live` run on that clip (graded against gold like any run). docs/QA_STUDIES.md › §13.
 *
 *   <studio>/?tab=gym&simDataset=<clipId>[&simRun=sim-live-defaults][&simLabel=...]
 *   (scripts/gym-sim-live.mjs opens this and waits for the run)
 *
 * It enters the Gym scenario or stack the clip's study belongs to (so the scenario's saved defaults
 * apply), loads the clip's playback.mp4 once (no loop), taps every frame into a trace stamped with the
 * clip's own playback time, attaches the app's readouts, and posts the run when the clip ends. Browser
 * models run exactly as they do live, which offline replay through the hub can't do.
 */
import { useEffect, useRef, useState } from "react";
import { sessionRecipe } from "../../core/gym-study";
import { freshReadouts } from "../../core/readout";
import { useSpatialTracker, useSpatialTrackerActions } from "../provider";
import { serializeFrameToTraceRow } from "./dual-session-recorder";

export interface GymSimLiveRequest {
  clipId: string;
  runId: string;
  label: string;
}

const RUN_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;

export function readGymSimLiveRequest(search: string): GymSimLiveRequest | null {
  const q = new URLSearchParams(search);
  const clipId = q.get("simDataset");
  if (!clipId) return null;
  const runId = (q.get("simRun") || "sim-live-defaults").toLowerCase();
  if (!RUN_ID.test(runId)) return null;
  return { clipId, runId, label: q.get("simLabel") || "Sim-live in the Studio Gym (saved defaults)" };
}

type Phase = "loading" | "playing" | "posting" | "done" | "error";

export function GymSimLiveRunner({
  request,
  onEnterGym,
}: {
  request: GymSimLiveRequest;
  /** Studio switches to the Gym with the study's scenario or stack selected. */
  onEnterGym: (target: { mode: "solo"; categoryId: string; scenarioId?: string } | { mode: "stack"; stackId: string; scenarioId?: string }) => void;
}) {
  const tracker = useSpatialTracker();
  const actions = useSpatialTrackerActions();
  const [phase, setPhase] = useState<Phase>("loading");
  const [msg, setMsg] = useState("Reading the clip's study…");
  const [rows, setRows] = useState(0);
  const [studyUrl, setStudyUrl] = useState<string | null>(null);
  const traceRef = useRef<Record<string, unknown>[]>([]);
  const startedRef = useRef(false);
  const postedRef = useRef(false);
  const sawPlaybackRef = useRef(false);
  const hub = tracker.serviceUrl.replace(/\/+$/, "");

  // 1. Find the study and its defaults home; enter that Gym scenario; load the clip.
  useEffect(() => {
    if (startedRef.current || !tracker.serviceConnected) return;
    startedRef.current = true;
    (async () => {
      try {
        const rec = await fetch(`${hub}/api/datasets/${encodeURIComponent(request.clipId)}/record`).then((r) => r.json());
        if (!rec?.ok) throw new Error(rec?.error || "clip not found");
        const cap = rec.clip?.capture || {};
        if (!cap.projectId || !cap.surface || !cap.study) throw new Error("This clip isn't in a study.");
        const ref = `${cap.projectId}/${cap.surface}/${cap.study}`;
        setStudyUrl(`${hub}/api/studies/${ref}/index.html`);
        const study = await fetch(`${hub}/api/studies/${ref}/record.json`).then((r) => r.json());
        const target = study?.study?.defaultsTarget;
        // An empty scenarioId means "the stack's own scenario": leave it to the Gym.
        if (target?.kind === "gym-solo") onEnterGym({ mode: "solo", categoryId: target.categoryId, scenarioId: target.scenarioId || undefined });
        else if (target?.kind === "gym-stack") onEnterGym({ mode: "stack", stackId: target.stackId, scenarioId: target.scenarioId || undefined });
        else throw new Error(`Study ${ref} isn't a Gym study (no Gym defaults target).`);
        // The seekable copy of the original footage; the original itself if that isn't made yet.
        const files = `${hub}/api/datasets/${encodeURIComponent(request.clipId)}/files`;
        // (A GET aborted once the headers are in: the hub doesn't answer HEAD.)
        const probe = new AbortController();
        const timer = setTimeout(() => probe.abort(), 5000);
        const hasPlayback = await fetch(`${files}/playback.mp4`, { signal: probe.signal })
          .then((r) => {
            probe.abort();
            return r.ok;
          })
          .catch(() => false)
          .finally(() => clearTimeout(timer));
        const video = hasPlayback ? "playback.mp4" : rec.clip?.raw?.file;
        if (!video) throw new Error("The clip has no original video.");
        // Let the Gym enter the scenario (and apply its saved defaults) before the first frame.
        await new Promise((r) => setTimeout(r, 800));
        await actions.loadVideoUrl(`${files}/${video}`, request.clipId, {
          loop: false,
          playbackRate: 1,
          autoPlay: true,
        });
        setPhase("playing");
        setMsg(`Playing ${request.clipId} through the Gym as if live…`);
      } catch (err) {
        setPhase("error");
        setMsg(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [tracker.serviceConnected, hub, request.clipId, actions, onEnterGym]);

  // 2. Tap every frame, stamped with the clip's playback time (the same row fields the recorder writes).
  useEffect(() => {
    if (phase !== "playing") return;
    const unsub = tracker.channel.subscribe((frame) => {
      const t = actions.getPlaybackTimeSec();
      if (t > 0.01) sawPlaybackRef.current = true;
      const row = serializeFrameToTraceRow(frame, t * 1000, false);
      const ro = freshReadouts(performance.now());
      if (ro.length) row.readout = ro.length === 1 ? ro[0] : ro;
      traceRef.current.push(row);
      if (traceRef.current.length % 30 === 0) setRows(traceRef.current.length);
    });
    return unsub;
  }, [phase, tracker.channel, actions]);

  // 3. When the clip ends, store the run.
  useEffect(() => {
    if (phase !== "playing" || !tracker.videoEnded || !sawPlaybackRef.current || postedRef.current) return;
    postedRef.current = true;
    setPhase("posting");
    (async () => {
      try {
        const recipe = sessionRecipe(tracker.session);
        const res = await fetch(`${hub}/api/datasets/${encodeURIComponent(request.clipId)}/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            runId: request.runId,
            kind: "sim-live",
            label: request.label,
            approach: "Gym sim-live",
            config: { recipe, models: recipe.modelOverrides, driver: "studio-gym-sim-live" },
            trace: traceRef.current,
          }),
        }).then((r) => r.json());
        if (!res?.ok) throw new Error(res?.error || "the hub refused the run");
        setPhase("done");
        setMsg(`Stored run ${request.runId} on ${request.clipId} (${traceRef.current.length} trace rows). It's graded once the clip's gold is locked.`);
      } catch (err) {
        setPhase("error");
        setMsg(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [phase, tracker.videoEnded, tracker.session, hub, request]);

  const tone =
    phase === "error" ? "border-rose-400/50 bg-rose-500/15 text-rose-100" : phase === "done" ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-100" : "border-sky-400/50 bg-sky-500/15 text-sky-100";
  return (
    <div data-testid="gym-sim-live" data-phase={phase} className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-4 py-2 text-[12px] shadow-xl ${tone}`}>
      <b>Sim-live</b> · {msg}
      {phase === "playing" ? ` ${rows} rows` : ""}
      {studyUrl && (
        <a className="ml-2 underline" href={studyUrl} target="_blank" rel="noreferrer">
          Study page
        </a>
      )}
    </div>
  );
}
