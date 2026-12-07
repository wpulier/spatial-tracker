/**
 * QA studies on the hub (docs/QA_STUDIES.md): one question per study, answered with footage that is
 * recorded into it. Apps use this to let the person pick a study before pressing Record and to show
 * what footage the study is still asking for.
 */

export interface FootageRequest {
  id: string;
  ask: string;
  why?: string | null;
  approach?: string | null;
  durationSec?: number | null;
  expectedCounts?: Record<string, number> | null;
  clips?: string[];
  state?: "open" | "recorded" | "gold" | "closed";
}

/** needs-context: nobody has said what the study is for yet, so nothing else is worth doing. */
export type StudyReadinessState = "needs-context" | "empty" | "needs-gold" | "needs-baseline" | "ready";

export interface StudyReadiness {
  state: StudyReadinessState;
  label: string;
  next: string;
  /** Every required arena item passes: experiments and promotions are allowed. */
  arenaReady?: boolean;
  /** Labels of the arena items that don't pass yet. */
  missing?: string[];
  goldClips: number;
  best: { runId: string; label?: string | null; mean: number; grade: string | null } | null;
  asRecorded: { mean: number; grade: string | null } | null;
}

/** One line of "Is this a good arena for QA?" (service/datasets/studies.py arena()). */
export interface StudyArenaItem {
  id: "goal" | "success" | "footage" | "subjective" | "gold" | "coverage" | "baseline" | string;
  required: boolean;
  ok: boolean;
  label: string;
  next: string | null;
}

/** RAW: no labels · LABELLING: drafted, not confirmed · GOLD: VALID · INVALID: trust broken. */
export type StudyClipChip = "RAW" | "LABELLING" | "GOLD" | "INVALID";

export interface StudyClipSummary {
  id: string;
  title: string;
  status: "VALID" | "INCOMPLETE" | "INVALID";
  chip: StudyClipChip;
  /** Only once the clip's labels are locked (blind gold pass). */
  asRecordedGrade: string | null;
  /** The person's words not given yet for this recording ("goal", "feelsWrong"). */
  contextMissing?: string[];
}

/** One step of a study's QA loop (service/datasets/studies.py loop_steps). */
export interface LoopStep {
  id: "goal" | "win" | "footage" | "labels" | "results" | "ship";
  n: number;
  label: string;
  state: "done" | "you" | "agent" | "waiting";
  current: boolean;
  todo?: string | null;
  short?: string | null;
  href?: string | null;
  detail?: string | null;
}

export interface StudySummary {
  projectId: string;
  surface: string;
  id: string;
  title?: string;
  question: string;
  counts: { VALID: number; INCOMPLETE: number; INVALID: number };
  clipCount: number;
  openRequests: FootageRequest[];
  /** Requests a new recording can still answer (not closed; a request may ask for several takes). */
  activeRequests?: FootageRequest[];
  experimentCount: number;
  /** Where the study stands, step by step, and whose turn each step is. */
  loop?: LoopStep[] | null;
  latestInsight?: string | null;
  labelKinds: string[];
  labelMode?: "event_windows" | "frame_exact";
  scorer?: string;
  readiness?: StudyReadiness;
  arena?: StudyArenaItem[];
  /** Gym studies: the scenario or stack whose saved defaults a winning run is promoted into. */
  defaultsTarget?: { kind: string; scenarioId?: string; stackId?: string; categoryId?: string } | null;
  clips?: StudyClipSummary[];
}

export interface NewStudy {
  projectId: string;
  surface: string;
  id: string;
  question: string;
  title?: string;
  success?: string;
  approaches?: Array<string | { label: string; change?: string; notes?: string }>;
  labels?: { kinds?: string[]; howTo?: string; mode?: "event_windows" | "frame_exact" };
  /** Study scorer (scripts/lib/scorers): gesture-events by default. */
  scorer?: string;
  /** Gym studies: where a winning run's settings go (the scenario's or stack's saved defaults). */
  defaultsTarget?: Record<string, string>;
  requests?: Array<{ ask: string; why?: string; expectedCounts?: Record<string, number> }>;
  by?: string;
}

const base = (serviceUrl: string) => serviceUrl.replace(/\/+$/, "");

/**
 * A link that opens exactly the test a study wants recorded (the study page's "Open Studio"):
 * `?tab=gym&study=<project>/<surface>/<study>&request=<id>`. Studio enters that study's Gym scenario or stack,
 * starts the camera, and sets Rec Test to record for that footage request.
 */
export function readStudyLink(search: string): { study: string; request: string | null } | null {
  const q = new URLSearchParams(search);
  const study = q.get("study") || "";
  if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*$/.test(study)) return null;
  const request = q.get("request");
  return { study, request: request && /^[a-z0-9][a-z0-9_-]{0,40}$/.test(request) ? request : null };
}

/**
 * Which footage request a new recording answers, before Record is pressed: the person's earlier choice
 * while it is still open, else the study's only open request, else none. A recording linked to its request
 * is what a pre-registered experiment (spec `footage.requests`) runs on, so the link must be made here.
 */
export function defaultRequestChoice(open: readonly Pick<FootageRequest, "id">[], current: string): string {
  if (current && open.some((r) => r.id === current)) return current;
  return open.length === 1 ? open[0].id : "";
}

/** Lowercase letters, digits and dashes: the form study ids take on disk. */
export function toStudyId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function studyPageUrl(serviceUrl: string, s: { projectId: string; surface: string; id?: string }): string {
  return `${base(serviceUrl)}/api/studies/${s.projectId}/${s.surface}/${s.id ? `${s.id}/` : ""}index.html`;
}

/**
 * The person's own words about a recording: what they were trying to do, what felt wrong.
 * Fields left out stay as they are; empty means "not given", which every page then asks for.
 */
export async function saveClipContext(
  serviceUrl: string,
  clipId: string,
  ctx: { goal?: string; feelsWrong?: string; expected?: string; by?: string },
): Promise<{ ok: boolean; error?: string; context?: { missing: string[] } }> {
  try {
    const res = await fetch(`${base(serviceUrl)}/api/datasets/${encodeURIComponent(clipId)}/context`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ctx),
    });
    return (await res.json()) as { ok: boolean; error?: string; context?: { missing: string[] } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Hub unreachable" };
  }
}

export function clipPageUrl(serviceUrl: string, clipId: string): string {
  return `${base(serviceUrl)}/api/datasets/${encodeURIComponent(clipId)}/page`;
}

/** Every study of a project (all its screens). Returns null when the hub predates studies or is unreachable. */
/** Every study on the hub (projects and the Gym), or null when the hub can't be reached. */
export async function fetchAllStudies(serviceUrl: string): Promise<StudySummary[] | null> {
  try {
    const res = await fetch(`${base(serviceUrl)}/api/studies`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; studies?: StudySummary[] };
    return body.ok && Array.isArray(body.studies) ? body.studies : null;
  } catch {
    return null;
  }
}

/** A study's full record (record.json): its goal, the person's words, requests, recordings, loop. */
export async function fetchStudyRecord(serviceUrl: string, ref: string): Promise<StudyRecord | null> {
  try {
    const res = await fetch(`${base(serviceUrl)}/api/studies/${ref}/record.json`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as StudyRecord & { ok?: boolean };
    return body.ok ? body : null;
  } catch {
    return null;
  }
}

export interface StudyRecord {
  study: { projectId: string; surface: string; id: string; title?: string; question: string; defaultsTarget?: Record<string, string> | null };
  feel?: { pains?: { id: string; text: string }[] } | null;
  readiness?: StudyReadiness;
  counts?: { VALID: number; INCOMPLETE: number; INVALID: number };
  win?: { status?: string; plain?: string } | null;
  experiments?: Array<{ id?: string; at?: string; summary?: string; withdrawn?: unknown }>;
  requests: (FootageRequest & { state: string })[];
  clips: { id: string; title: string; status: { status: string; goldBy?: string | null }; context?: { feelsWrong?: string | null } | null }[];
  loop?: LoopStep[];
}

/** The study's "Record" link: Studio opened on exactly the test it wants recorded (see readStudyLink). */
export function studyRecordLink(ref: string, requestId: string): string {
  return `/studio/?tab=gym&${new URLSearchParams({ study: ref, request: requestId })}`;
}

/** A study's key: "<project>/<surface>/<study>". */
export function studyRef(s: { projectId: string; surface: string; id: string }): string {
  return `${s.projectId}/${s.surface}/${s.id}`;
}

export async function fetchProjectStudies(serviceUrl: string, projectId: string): Promise<StudySummary[] | null> {
  try {
    const res = await fetch(`${base(serviceUrl)}/api/studies?${new URLSearchParams({ projectId })}`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; studies?: StudySummary[] };
    return body.ok && Array.isArray(body.studies) ? body.studies : null;
  } catch {
    return null;
  }
}

export interface AddFootageOptions {
  projectId: string;
  surface: string;
  study: string;
  file: Blob & { name?: string };
  /** Was the footage mirrored like a selfie camera? Without it the clip can never reach gold. */
  mirrorX: boolean;
  /** What was performed, e.g. { select: "pinch-down" }; lets gesture A/B tests use matching footage only. */
  performed?: Record<string, string>;
  title?: string;
  recordedBy?: string;
}

/**
 * Add footage recorded outside the app to a study. It arrives with no run of its own (no live
 * trace); a baseline replay or sim-live run gives it one.
 */
export async function addFootageToStudy(serviceUrl: string, opts: AddFootageOptions): Promise<{ ok: boolean; datasetId?: string; error?: string }> {
  const name = opts.file.name || "footage.mp4";
  const ext = (name.match(/\.(webm|mp4|mov|mkv)$/i)?.[1] || "mp4").toLowerCase();
  const meta = {
    title: opts.title || name.replace(/\.[^.]+$/, ""),
    origin: "external-import",
    schemaId: "hand-4state-v1",
    projectId: opts.projectId,
    surface: opts.surface,
    study: opts.study,
    mirrorX: opts.mirrorX,
    ...(opts.performed && Object.keys(opts.performed).length ? { performed: opts.performed } : {}),
    ...(opts.recordedBy ? { recordedBy: opts.recordedBy } : {}),
  };
  const form = new FormData();
  form.append("meta", new Blob([JSON.stringify(meta)], { type: "application/json" }), "session_meta.json");
  form.append("raw", opts.file, `raw.${ext}`);
  try {
    const res = await fetch(`${base(serviceUrl)}/api/datasets/ingest`, { method: "POST", body: form });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; summary?: { id?: string }; error?: string };
    return res.ok && body.ok && body.summary?.id
      ? { ok: true, datasetId: body.summary.id }
      : { ok: false, error: body.error || `Upload failed (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Hub unreachable" };
  }
}

/** Studies for one app screen. Returns [] when the hub is older than studies or unreachable. */
export async function fetchStudies(serviceUrl: string, filter: { projectId: string; surface: string }): Promise<StudySummary[]> {
  try {
    const q = new URLSearchParams({ projectId: filter.projectId, surface: filter.surface });
    const res = await fetch(`${base(serviceUrl)}/api/studies?${q}`, { cache: "no-store" });
    if (!res.ok) return [];
    const body = (await res.json()) as { ok?: boolean; studies?: StudySummary[] };
    return body.ok && Array.isArray(body.studies) ? body.studies : [];
  } catch {
    return [];
  }
}

export async function createStudy(serviceUrl: string, spec: NewStudy): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${base(serviceUrl)}/api/studies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(spec),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return res.ok && body.ok ? { ok: true } : { ok: false, error: body.error || `Hub refused the study (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Hub unreachable" };
  }
}
