"use client";

/**
 * The Gym's own QA zone (docs/QA_STUDIES.md §13): the studies for the scenario or stack on stage.
 * Each starts from a goal ("New study"), a recording (Rec Test) or an upload (Add footage), and is
 * worked to a graded outcome that's promoted back into this scenario's saved defaults. "Record into"
 * picks which of them Rec Test files the next recording into.
 */
import { useEffect, useMemo, useState } from "react";
import { createFactoryDefaultsState } from "../core/defaults-store";
import {
  getGymRecordTarget,
  gymContextKey,
  gymLabelKinds,
  setGymRecordTarget,
  toGymStudyId,
  unshippedDefaults,
  GYM_PROJECT_ID,
  GYM_SURFACE,
} from "../core/gym-study";
import { getOrFallbackGymScenario } from "../gym";
import { useSpatialTracker } from "./provider";
import { StudiesSection } from "./StudiesSection";
import type { StudySummary } from "./datasets/studies-api";

export function GymStudiesZone({ scenarioId, contextTitle }: { scenarioId: string; contextTitle: string }) {
  const tracker = useSpatialTracker();
  const session = tracker.session;
  const key = gymContextKey(session, scenarioId);
  const [target, setTarget] = useState<string | null>(() => getGymRecordTarget(key));
  useEffect(() => setTarget(getGymRecordTarget(key)), [key]);

  const defaultsTarget = useMemo((): ({ kind: string } & Record<string, string>) | null => {
    if (session.mode === "gym-solo" && session.soloCategoryId) return { kind: "gym-solo", categoryId: String(session.soloCategoryId), scenarioId };
    if (session.mode === "gym-stack" && session.activeStackId) return { kind: "gym-stack", stackId: session.activeStackId, scenarioId };
    return null;
  }, [session.mode, session.soloCategoryId, session.activeStackId, scenarioId]);
  const unshipped = useMemo(
    () =>
      defaultsTarget
        ? unshippedDefaults(
            tracker.defaults,
            createFactoryDefaultsState(),
            defaultsTarget,
            getOrFallbackGymScenario(scenarioId).soloActionBindings as Record<string, unknown> | undefined,
          )
        : [],
    [tracker.defaults, defaultsTarget, scenarioId],
  );
  if (!key || !defaultsTarget) return null;

  const ownStudy = toGymStudyId(defaultsTarget.kind === "gym-stack" ? defaultsTarget.stackId : scenarioId);
  const mine = (s: StudySummary) => {
    if (s.surface !== GYM_SURFACE) return false;
    if (s.id === ownStudy) return true;
    const t = s.defaultsTarget;
    if (!t) return false;
    return defaultsTarget.kind === "gym-stack" ? t.kind === "gym-stack" && t.stackId === defaultsTarget.stackId : t.kind === "gym-solo" && t.scenarioId === scenarioId;
  };
  const choose = (id: string | null) => {
    setGymRecordTarget(key, id && id !== ownStudy ? id : null);
    setTarget(id && id !== ownStudy ? id : null);
  };

  return (
    <section className="mt-3 rounded-[6px] border border-[#333333] bg-[#242424] p-3" data-testid="gym-studies-zone">
      <div className="mb-2 px-1 text-[11px] text-[#888888]">
        Rec Test files into <b className="font-medium text-[#e8e8e8]">{target || ownStudy}</b>
        {target ? (
          <button type="button" className="ml-2 text-[#ff7a2c] hover:underline" onClick={() => choose(null)}>
            back to {ownStudy}
          </button>
        ) : null}
      </div>
      {unshipped.length > 0 && (
        <div className="mb-3 rounded-xl border border-amber-400/25 bg-amber-500/[0.06] px-3 py-2 text-[11.5px] text-amber-100/90" data-testid="gym-unshipped">
          <div className="font-medium">Saved on this machine, not yet in the tracker&rsquo;s factory defaults</div>
          <div className="text-amber-100/60">
            New installs and new projects start from the factory defaults. Once these hold up on gold footage, ship them in a PR (
            {defaultsTarget.kind === "gym-stack" ? "BUILTIN_STACKS in src/core/defaults-store.ts" : "the scenario's soloActionBindings / factory category defaults"}).
          </div>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {unshipped.slice(0, 8).map((c) => (
              <li key={c.path}>
                {c.path}: {JSON.stringify(c.factory)} → {JSON.stringify(c.saved)}
              </li>
            ))}
            {unshipped.length > 8 && <li>+{unshipped.length - 8} more</li>}
          </ul>
        </div>
      )}
      <StudiesSection
        projectId={GYM_PROJECT_ID}
        title={`QA studies · ${contextTitle}`}
        blurb="Start one from a goal, a recording (Rec Test) or an upload. Work it to a graded result, then promote the winner into this scenario's saved defaults."
        filter={mine}
        newStudyDefaults={{
          surface: GYM_SURFACE,
          kinds: gymLabelKinds(session.actionBindings),
          defaultsTarget,
          note: `Tied to ${contextTitle}: its recordings come from here and its winner is promoted into this scenario's saved defaults.`,
        }}
        onCreated={(id) => choose(id)}
        rowExtra={(s) =>
          (target || ownStudy) === s.id ? (
            <span className="rounded-full bg-rose-500/15 px-2.5 py-1 text-[11px] text-rose-200">● Recording here</span>
          ) : (
            <button
              type="button"
              onClick={() => choose(s.id)}
              className="rounded-full border border-white/[0.12] px-2.5 py-1 text-[11px] text-white/70 hover:bg-white/[0.06]"
            >
              Record here
            </button>
          )
        }
      />
    </section>
  );
}
