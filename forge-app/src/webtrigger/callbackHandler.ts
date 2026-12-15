import { resolveIssuePerformanceSla } from '../confluence/slaParser';
import { verifyCallbackSignature } from '../gcp/computeClient';
import { deleteRunVmBestEffort } from '../gcp/vmCleanup';
import { postBenchmarkCommentToJira, uploadArtifactsToJiraIssue } from '../jira/jiraHelpers';
import { evaluateRunAgainstSla } from '../gate/slaEvaluator';
import { resolveEffectiveSla } from '../policy/framegatePolicy';
import {
  addSprintSpendUsd,
  getIssueRuns,
  getOrCreateCallbackSecret,
  saveIssueRun,
} from '../storage/store';
import {
  GeneratedArtifact,
  GpuBenchmarkRun,
  GpuExecutionPlan,
  RenderDiffSummary,
  VideoTimelineEvent,
} from '../types';

export interface WebtriggerRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  queryParameters?: Record<string, string[] | undefined>;
  body?: string;
}

interface IncomingGpuTelemetry {
  action?: 'telemetry' | 'trigger';
  runId?: string;
  issueKey: string;
  buildId?: string;
  intent?: string;
  plan?: GpuExecutionPlan;
  artifacts?: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
  videoEvents?: VideoTimelineEvent[];
  consoleLines?: string[];
  visualDiffPct?: number;
  sceneName?: string;
  gpuModel?: string;
  avgFps?: number;
  onePercentLowFps?: number;
  peakVramGb?: number;
  p99LatencyMs?: number;
  shaderErrors?: number;
  durationSec?: number;
  estimatedCostUsd?: number;
  fpsSeries?: number[];
  vmInstanceName?: string;
  vmTerminated?: boolean;
  /** Runner could not execute the plan. */
  error?: string;
  measurement?: Record<string, string | number | boolean | null>;
  baseline?: GpuBenchmarkRun['baseline'];
  renderDiff?: RenderDiffSummary;
  /** `.framegate.yml` of the checked-out candidate: raw text and the runner's parsed `sla`. */
  repoPolicy?: { raw?: string; sla?: unknown } | null;
}

function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

function getHeader(headers: WebtriggerRequest['headers'], name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] || '' : v || '';
    }
  }
  return '';
}

function getQueryParam(query: WebtriggerRequest['queryParameters'], name: string): string {
  if (!query) return '';
  const val = query[name];
  return Array.isArray(val) ? val[0] || '' : '';
}

export async function handleGpuTelemetryWebtrigger(
  req: WebtriggerRequest,
  onRemoteTrigger?: (params: {
    issueKey: string;
    buildId?: string;
    intent?: string;
    originSurface?: 'bitbucket';
  }) => Promise<{ run: GpuBenchmarkRun }>
) {
  const method = (req.method || 'POST').toUpperCase();
  const signature = getHeader(req.headers, 'x-framegate-signature');
  const secret = await getOrCreateCallbackSecret();

  // 1. Signed GET query from Bitbucket Merge Check / Bitbucket PR Card (zero fake auto-seeding!)
  if (method === 'GET') {
    const issueKey = (getQueryParam(req.queryParameters, 'issueKey') || 'ENG-142')
      .trim()
      .toUpperCase();
    const expectedMessage = `GET:${issueKey}`;
    if (!verifyCallbackSignature(expectedMessage, signature, secret)) {
      return {
        statusCode: 401,
        headers: { 'Content-Type': ['application/json'] },
        body: JSON.stringify({ error: 'Invalid HMAC signature for Bitbucket GET status check' }),
      };
    }

    const [{ sla, sceneName, issueSummary }, runs] = await Promise.all([
      resolveIssuePerformanceSla(issueKey),
      getIssueRuns(issueKey),
    ]);

    return {
      statusCode: 200,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({
        ok: true,
        issueKey,
        issueSummary,
        sceneName,
        sla,
        latestRun: runs[0] || null,
        runs,
      }),
    };
  }

  // 2. Signed POST (Bitbucket/CI remote NL intent trigger OR GCP GPU VM telemetry callback)
  const rawBody = req.body || '';
  if (!verifyCallbackSignature(rawBody, signature, secret)) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ error: 'Invalid HMAC signature on FrameGate callback' }),
    };
  }

  let payload: IncomingGpuTelemetry;
  try {
    payload = JSON.parse(rawBody) as IncomingGpuTelemetry;
  } catch {
    return {
      statusCode: 400,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ error: 'Malformed JSON body' }),
    };
  }

  if (payload.action === 'trigger' && payload.issueKey && onRemoteTrigger) {
    const triggered = await onRemoteTrigger({
      issueKey: payload.issueKey.trim().toUpperCase(),
      buildId: payload.buildId?.trim(),
      intent: payload.intent?.trim(),
      originSurface: 'bitbucket',
    });
    return {
      statusCode: 200,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ ok: true, run: triggered.run }),
    };
  }

  if (!payload.issueKey || !payload.runId) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': ['application/json'] },
      body: JSON.stringify({ error: 'Missing required fields: issueKey, runId' }),
    };
  }

  const normalizedKey = payload.issueKey.trim().toUpperCase();
  const { sla: baseSla, sceneName: resolvedScene } = await resolveIssuePerformanceSla(normalizedKey);
  const existingRuns = await getIssueRuns(normalizedKey);
  const previous = existingRuns.find((r) => r.runId === payload.runId);
  const buildId = payload.buildId || previous?.buildId || 'candidate/head';
  const sceneName = payload.sceneName || previous?.sceneName || resolvedScene;
  const plan = payload.plan || previous?.plan;
  const intent = payload.intent || previous?.intent || plan?.intent;

  // Thresholds: Confluence / default SLA, overridden by the repository's .framegate.yml.
  const { sla, warnings: policyWarnings } = resolveEffectiveSla(baseSla, payload.repoPolicy);

  const avgFps = finiteNumber(payload.avgFps) ?? 0;
  const onePercentLowFps = finiteNumber(payload.onePercentLowFps) ?? 0;
  const peakVramGb = finiteNumber(payload.peakVramGb) ?? 0;
  const shaderErrors = finiteNumber(payload.shaderErrors) ?? 0;
  const visualDiffPct = finiteNumber(payload.visualDiffPct) ?? finiteNumber(payload.renderDiff?.changedPixelPct);
  const p99LatencyMs =
    finiteNumber(payload.p99LatencyMs) ?? finiteNumber(payload.computeResults?.p99LatencyMs);
  const isSceneWorkload =
    plan?.workloadKind !== 'cuda-compute' && plan?.workloadKind !== 'custom-gpu-script';
  // A scene run that reports no frame rate did not measure anything; never let it pass.
  const error =
    (typeof payload.error === 'string' && payload.error.trim()) ||
    (isSceneWorkload && avgFps <= 0 ? 'Runner callback contained no frame-rate measurement.' : undefined) ||
    undefined;

  const { status, summary } = evaluateRunAgainstSla(
    {
      avgFps,
      onePercentLowFps,
      peakVramGb,
      shaderErrors,
      p99LatencyMs,
      visualDiffPct,
      error,
      softwareRendering: payload.measurement?.softwareRendering === true,
    },
    sla,
    buildId,
    sceneName,
    plan
  );

  // Evidence is exactly what the runner produced. Nothing is synthesised on this side.
  const rawArtifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
  const uploadedArtifacts = await uploadArtifactsToJiraIssue(normalizedKey, rawArtifacts);

  const consoleLines = [
    ...(Array.isArray(payload.consoleLines) ? payload.consoleLines.map(String) : []),
    ...policyWarnings.map((w) => `[.framegate.yml] ${w}`),
  ];

  const costUsd = finiteNumber(payload.estimatedCostUsd) ?? 0;
  const completedRun: GpuBenchmarkRun = {
    runId: payload.runId,
    issueKey: normalizedKey,
    buildId,
    sceneName,
    intent,
    plan,
    artifacts: uploadedArtifacts,
    computeResults: payload.computeResults,
    videoEvents: payload.videoEvents,
    consoleLines: consoleLines.length > 0 ? consoleLines.slice(-80) : undefined,
    visualDiffPct,
    error,
    measurement: payload.measurement,
    baseline: payload.baseline,
    renderDiff: payload.renderDiff,
    effectiveSla: sla,
    mode: 'gcp',
    gpuModel: payload.gpuModel || previous?.gpuModel || 'unknown GPU',
    status,
    avgFps,
    onePercentLowFps,
    peakVramGb,
    shaderErrors,
    durationSec: finiteNumber(payload.durationSec) ?? 0,
    estimatedCostUsd: costUsd,
    fpsSeries: Array.isArray(payload.fpsSeries) ? payload.fpsSeries.map(Number).filter(Number.isFinite) : [],
    summary,
    vmInstanceName: payload.vmInstanceName || previous?.vmInstanceName,
    vmZone: previous?.vmZone,
    vmTerminated: payload.vmTerminated ?? true,
    createdAt: previous?.createdAt || new Date().toISOString(),
    completedAt: new Date().toISOString(),
  };

  await saveIssueRun(normalizedKey, completedRun);
  // The runner has delivered; remove the VM and its disk instead of leaving it stopped.
  await deleteRunVmBestEffort(completedRun.vmInstanceName, completedRun.vmZone);
  await addSprintSpendUsd(costUsd, normalizedKey);
  await postBenchmarkCommentToJira(normalizedKey, completedRun);

  return {
    statusCode: 200,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify({ ok: true, status, runId: completedRun.runId }),
  };
}
