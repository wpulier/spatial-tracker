/**
 * Studio-only typed HTTP client for `:8770/api/datasets/*`.
 * Never imported by lightweight consumer entrypoints (`/provider`, `/overlay`, `/phone`).
 */

export type DatasetStage = "untagged" | "staging" | "verified";

export interface DatasetSchemaState {
  state: string;
  priority: number;
  label: string;
  short: string;
  action: string;
  color: string;
  rule: string;
}

export interface DatasetSchema {
  id: string;
  version: string;
  name: string;
  description: string;
  modalities: string[];
  contactCriterion?: string;
  states: DatasetSchemaState[];
}

export interface DatasetStateStat {
  label: string;
  action: string;
  segments: number;
  primarySegments?: number;
  skewSegments?: number;
  frames: number;
  durationSec: number;
  percent: number;
}

export interface DatasetRubricCheck {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface DatasetRubricReport {
  passed: boolean;
  passedCount: number;
  totalChecks: number;
  score: number;
  schemaId?: string;
  totalFrames?: number;
  segmentCount?: number;
  checks: DatasetRubricCheck[];
}

export interface DatasetEvalSummary {
  id: string;
  source: string;
  createdAt: string;
  scorerVersion?: string | null;
  compositeScore?: number | null;
  macroF1: number | null;
  debouncedMacroF1: number | null;
  frameAccuracy: number | null;
  disagreementCount: number;
}

export interface DatasetSummary {
  id: string;
  stage: DatasetStage;
  title: string;
  description: string;
  schemaId: string;
  sourceOrigin: string;
  scenarioId?: string | null;
  tags: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  totalFrames: number;
  durationSec: number;
  fps: number;
  segmentCount: number;
  nuanceCount: number;
  byState?: Record<string, DatasetStateStat> | null;
  media: {
    rawFile: string | null;
    playbackFile: string | null;
    overlayRawFile: string | null;
    overlayPlaybackFile: string | null;
  };
  hasOverlay: boolean;
  hasLiveTrace: boolean;
  hasTimeline: boolean;
  hasEvents?: boolean;
  hasInspector: boolean;
  labelMode?: "frame_exact" | "event_windows" | "unlabeled";
  datasetSplit?: "train" | "holdout";
  evalDefaults?: { mirror: 0 | 1; scenarioTag?: string | null };
  humanVerified?: boolean;
  /** A person confirmed the scored labels and they haven't changed since (blind gold pass done). */
  labelsLocked?: boolean;
  humanSpotCheck?: {
    reviewedBy: string;
    reviewedAt: string;
    totalChecked: number;
    agreementPct: number;
    passed: boolean;
  } | null;
  thumbRel: string | null;
  rubric: {
    passed: boolean;
    score: number;
    passedCount: number;
    totalChecks: number;
    humanVerified?: boolean;
  } | null;
  candidatesUnreviewed: number;
  evalCount: number;
  latestEval: DatasetEvalSummary | null;
  bestEval?: DatasetEvalSummary | null;
  userFlagsCount: number;
  dirPath: string;
  /** Gold status worked out from the clip's files (docs/QA_STUDIES.md §2), with the next step per blocker. */
  clipStatus?: {
    status: "VALID" | "INCOMPLETE" | "INVALID";
    reasons: string[];
    blockers?: { code: string; reason: string; fix: string; severity: "invalid" | "incomplete" }[];
    labelsLocked?: boolean;
    labelsSha256?: string | null;
  };
  /** The QA study the clip belongs to, if any. */
  study?: { projectId: string; surface: string; id: string } | null;
  /** Hub path of the clip's review page. */
  pageUrl?: string;
}

export interface ForgeJobStatus {
  datasetId: string;
  status: "running" | "done" | "error";
  stage: string;
  percent: number;
  message: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface DatasetCatalog {
  ok: boolean;
  vaultDir: string;
  counts: Record<DatasetStage, number>;
  datasets: DatasetSummary[];
  byStage: Record<DatasetStage, DatasetSummary[]>;
  schemas: DatasetSchema[];
  jobs?: Record<string, ForgeJobStatus>;
  updatedAt: string;
}

export interface TimelineSegment {
  index: number;
  id: string;
  state: string;
  label: string;
  action: string;
  intentRole?: "primary" | "transition_skew";
  leftPinched?: boolean;
  rightPinched?: boolean;
  inFrame: number;
  outFrame: number;
  frameCount: number;
  inSec: number;
  outSec: number;
  durationSec: number;
  inTimecode: string;
  outTimecode: string;
  inImage: string;
  midImage: string;
  outImage: string;
  inThumb: string;
  outThumb: string;
  activeHands: string;
  motionDetail: string;
  validationNote?: string;
}

export interface NuanceEdgeCase {
  id: string;
  category: string;
  frame: number;
  endFrame?: number;
  hand?: string;
  visionPinchRatio?: number | null;
  trueState?: string;
  title: string;
  detail: string;
}

export interface AuditCandidateItem {
  id: string;
  category: string;
  frame: number;
  endFrame: number;
  hand?: string;
  visionPinchRatio?: number | null;
  title: string;
  detail: string;
  reviewed: boolean;
  verdict?: string | null;
  note?: string;
}

export interface DatasetTimeline {
  schemaVersion: string;
  schemaId?: string;
  title: string;
  sourceVideo: {
    originalFile: string;
    webPlaybackFile: string;
    overlayPlaybackFile?: string | null;
    framesDir: string;
    thumbsDir: string;
    width: number;
    height: number;
    totalFrames: number;
    durationSec: number;
    effectiveFps: number;
  };
  gestureGrammar: {
    contactCriterion?: string;
    states: DatasetSchemaState[];
    verificationMethod?: string;
  };
  handContactChannels?: {
    screenLeftUserRight: [number, number][];
    screenRightUserLeft: [number, number][];
  };
  nuanceAudit?: {
    auditPass?: string;
    calibrationInsights?: string[];
    edgeCases?: NuanceEdgeCase[];
  };
  summary: {
    segmentCount: number;
    primarySegmentCount?: number;
    skewSegmentCount?: number;
    byState: Record<string, DatasetStateStat>;
  };
  segments: TimelineSegment[];
  /** [frame, ptsSec, segIndex, leftPinched, rightPinched, lPr, rPr, lCx, rCx] */
  frames: Array<[number, number, number, number, number, number | null, number | null, number | null, number | null]>;
}

export interface EvalDisagreement {
  id: string;
  kind: "false_positive" | "false_negative" | "state_confusion" | "skew_edge";
  inFrame: number;
  outFrame: number;
  frameCount: number;
  inSec: number;
  outSec: number;
  inTimecode: string;
  outTimecode: string;
  truthState: string;
  predictedState: string;
  segmentId?: string | null;
}

export interface DatasetEval {
  id: string;
  createdAt: string;
  source: string;
  schemaId: string;
  traceRowCount: number;
  modelsUsed: Record<string, unknown>;
  notes: string;
  metrics: {
    frameAccuracy: number;
    macroF1: number;
    debouncedFrameAccuracy: number;
    debouncedMacroF1: number;
    perState: Record<
      string,
      { support: number; tp: number; fp: number; fn: number; precision: number; recall: number; f1: number }
    >;
    latencies: {
      onsetSamples: number;
      onsetMedianMs: number | null;
      onsetP95Ms: number | null;
      onsetMedianFrames: number | null;
      releaseSamples: number;
      releaseMedianMs: number | null;
      releaseP95Ms: number | null;
      releaseMedianFrames: number | null;
    };
    nuance: {
      softPalmRejectionRate: number | null;
      softPalmFrames: number;
      nearContactRejectionRate: number | null;
      nearContactFrames: number;
      flatPadRecallRate: number | null;
      flatPadFrames: number;
      skewStabilityScore: number | null;
      skewEdges: number;
      connectingZoomFlashes: number;
      pinchApproachingFlashes: number;
    };
  };
  actualSegments: Array<{ state: string; inFrame: number; outFrame: number; frameCount: number; inSec: number; outSec: number }>;
  disagreements: EvalDisagreement[];
  predictedStates: string[];
  markdownReport: string;
}

export interface DatasetDetail {
  ok: boolean;
  summary: DatasetSummary;
  manifest: Record<string, unknown> | null;
  sessionMeta: {
    title?: string;
    origin?: string;
    scenarioId?: string;
    mirrorX?: boolean;
    activeModels?: Record<string, string>;
    userFlags?: Array<{ tMs: number; frameSeq?: number; gesture?: string; note?: string }>;
  } | null;
  timeline: DatasetTimeline | null;
  candidates: { items: AuditCandidateItem[]; generatedAt?: string } | null;
  rubricReport: DatasetRubricReport | null;
  auditSheets: string[];
  evals: DatasetEval[];
  job?: ForgeJobStatus | null;
}

export interface TimelinePatchPayload {
  frameOverrides?: Array<{
    inFrame: number;
    outFrame: number;
    leftPinched?: boolean;
    rightPinched?: boolean;
    state?: string;
  }>;
  reviewCandidates?: Array<{ id: string; reviewed: boolean; verdict?: string; note?: string }>;
  reviewAll?: boolean;
  addEdgeCase?: Omit<NuanceEdgeCase, "id"> & { id?: string };
  removeEdgeCaseId?: string;
  title?: string;
  description?: string;
  tags?: string[];
}

function normBase(serviceUrl: string): string {
  return serviceUrl.replace(/\/+$/, "");
}

export function datasetFileUrl(serviceUrl: string, datasetId: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "");
  return `${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}/files/${cleanRel}`;
}

export async function fetchDatasetCatalog(serviceUrl: string): Promise<DatasetCatalog> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching datasets`);
  return (await res.json()) as DatasetCatalog;
}

export async function fetchDatasetDetail(serviceUrl: string, datasetId: string): Promise<DatasetDetail> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching dataset ${datasetId}`);
  return (await res.json()) as DatasetDetail;
}

export async function ingestDatasetForm(
  serviceUrl: string,
  form: FormData,
): Promise<{ ok: boolean; summary?: DatasetSummary; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/ingest`, {
    method: "POST",
    body: form,
  });
  return (await res.json()) as { ok: boolean; summary?: DatasetSummary; error?: string };
}

export async function startForgeDataset(
  serviceUrl: string,
  datasetId: string,
  schemaId?: string,
): Promise<{ ok: boolean; started?: boolean; job?: ForgeJobStatus; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}/forge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(schemaId ? { schemaId } : {}),
  });
  return (await res.json()) as { ok: boolean; started?: boolean; job?: ForgeJobStatus; error?: string };
}

export async function patchDatasetTimeline(
  serviceUrl: string,
  datasetId: string,
  patch: TimelinePatchPayload,
): Promise<{ ok: boolean; summary?: DatasetSummary; timeline?: DatasetTimeline; rubricReport?: DatasetRubricReport; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}/timeline`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return (await res.json()) as {
    ok: boolean;
    summary?: DatasetSummary;
    timeline?: DatasetTimeline;
    rubricReport?: DatasetRubricReport;
    error?: string;
  };
}

export async function promoteDataset(
  serviceUrl: string,
  datasetId: string,
  force = false,
): Promise<{ ok: boolean; summary?: DatasetSummary; rubricReport?: DatasetRubricReport; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}/promote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ force }),
  });
  return (await res.json()) as {
    ok: boolean;
    summary?: DatasetSummary;
    rubricReport?: DatasetRubricReport;
    error?: string;
  };
}

export async function runDatasetEval(
  serviceUrl: string,
  datasetId: string,
  opts?: { source?: string; trace?: unknown[]; modelsUsed?: Record<string, unknown>; notes?: string },
): Promise<{ ok: boolean; eval?: DatasetEval; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}/evals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts ?? {}),
  });
  return (await res.json()) as { ok: boolean; eval?: DatasetEval; error?: string };
}

export async function deleteDataset(serviceUrl: string, datasetId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`${normBase(serviceUrl)}/api/datasets/${encodeURIComponent(datasetId)}`, {
    method: "DELETE",
  });
  return (await res.json()) as { ok: boolean; error?: string };
}
