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

export type StudyReadinessState = "empty" | "needs-gold" | "needs-baseline" | "ready";

export interface StudyReadiness {
  state: StudyReadinessState;
  label: string;
  next: string;
  goldClips: number;
  best: { runId: string; label?: string | null; mean: number; grade: string | null } | null;
  asRecorded: { mean: number; grade: string | null } | null;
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
  experimentCount: number;
  latestInsight?: string | null;
  labelKinds: string[];
  labelMode?: "event_windows" | "frame_exact";
  scorer?: string;
  readiness?: StudyReadiness;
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
  requests?: Array<{ ask: string; why?: string; expectedCounts?: Record<string, number> }>;
  by?: string;
}

const base = (serviceUrl: string) => serviceUrl.replace(/\/+$/, "");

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

export function clipPageUrl(serviceUrl: string, clipId: string): string {
  return `${base(serviceUrl)}/api/datasets/${encodeURIComponent(clipId)}/page`;
}

/** Every study of a project (all its screens). Returns null when the hub predates studies or is unreachable. */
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
