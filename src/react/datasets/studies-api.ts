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
}

export interface NewStudy {
  projectId: string;
  surface: string;
  id: string;
  question: string;
  title?: string;
  success?: string;
  approaches?: Array<string | { label: string; change?: string; notes?: string }>;
  labels?: { kinds?: string[]; howTo?: string };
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
