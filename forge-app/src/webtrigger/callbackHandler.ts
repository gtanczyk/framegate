import { synthesizeExecutionPlanLocally } from '../agent/intentPlanner';
import { resolveIssuePerformanceSla } from '../confluence/slaParser';
import { verifyCallbackSignature } from '../gcp/computeClient';
import { postBenchmarkCommentToJira } from '../jira/jiraHelpers';
import {
  buildArtifactsForPlan,
  createSandboxBenchmarkRun,
  evaluateRunAgainstSla,
} from '../sandbox/demoRuns';
import {
  addSprintSpendUsd,
  getGpuConfig,
  getIssueRuns,
  getOrCreateCallbackSecret,
  saveIssueRun,
} from '../storage/store';
import { GeneratedArtifact, GpuBenchmarkRun, GpuExecutionPlan } from '../types';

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
  sceneName?: string;
  gpuModel?: string;
  avgFps?: number;
  onePercentLowFps?: number;
  peakVramGb?: number;
  shaderErrors?: number;
  durationSec?: number;
  estimatedCostUsd?: number;
  fpsSeries?: number[];
  vmInstanceName?: string;
  vmTerminated?: boolean;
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

  // 1. Signed GET query from Bitbucket Merge Check / Bitbucket PR Card
  if (method === 'GET') {
    const issueKey = (getQueryParam(req.queryParameters, 'issueKey') || 'GAME-142')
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

    const [{ sla, sceneName, issueSummary }, config] = await Promise.all([
      resolveIssuePerformanceSla(issueKey),
      getGpuConfig(),
    ]);
    let runs = await getIssueRuns(issueKey);
    if (runs.length === 0 && config.mode === 'sandbox') {
      const brokenPlan = synthesizeExecutionPlanLocally({
        intent: 'Sprawdź regresję shadera w build-141 i zbierz screenshoty Before/After oraz FPS',
        issueKey,
        buildId: 'build-141',
        sceneName,
        sla,
        config,
        originSurface: 'bitbucket',
      });
      await saveIssueRun(
        issueKey,
        createSandboxBenchmarkRun({
          issueKey,
          buildId: 'build-141',
          sceneName,
          sla,
          intent: brokenPlan.intent,
          plan: brokenPlan,
        })
      );
      const fixedPlan = synthesizeExecutionPlanLocally({
        intent: 'Zweryfikuj poprawkę build-142 na GPU pod kątem budżetu 60 FPS i wygeneruj screenshoty',
        issueKey,
        buildId: 'build-142',
        sceneName,
        sla,
        config,
        originSurface: 'bitbucket',
      });
      runs = await saveIssueRun(
        issueKey,
        createSandboxBenchmarkRun({
          issueKey,
          buildId: 'build-142',
          sceneName,
          sla,
          intent: fixedPlan.intent,
          plan: fixedPlan,
        })
      );
    }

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

  const { sla, sceneName: resolvedScene } = await resolveIssuePerformanceSla(payload.issueKey);
  const existingRuns = await getIssueRuns(payload.issueKey);
  const previous = existingRuns.find((r) => r.runId === payload.runId);
  const buildId = payload.buildId || previous?.buildId || 'build-142';
  const sceneName = payload.sceneName || previous?.sceneName || resolvedScene;
  const plan = payload.plan || previous?.plan;
  const intent = payload.intent || previous?.intent || plan?.intent;

  const avgFps = Number(payload.avgFps ?? 0);
  const onePercentLowFps = Number(payload.onePercentLowFps ?? 0);
  const peakVramGb = Number(payload.peakVramGb ?? 0);
  const shaderErrors = Number(payload.shaderErrors || 0);

  const { status, summary } = evaluateRunAgainstSla(
    { avgFps, onePercentLowFps, peakVramGb, shaderErrors },
    sla,
    buildId,
    sceneName,
    plan
  );

  const fallbackArtifacts = buildArtifactsForPlan({
    plan,
    metrics: { avgFps, onePercentLowFps, peakVramGb, shaderErrors },
    buildId,
    sceneName,
    isRegression: status === 'BLOCK',
  });

  const costUsd = Number(payload.estimatedCostUsd ?? 0.012);
  const completedRun: GpuBenchmarkRun = {
    runId: payload.runId,
    issueKey: payload.issueKey,
    buildId,
    sceneName,
    intent,
    plan,
    artifacts:
      Array.isArray(payload.artifacts) && payload.artifacts.length > 0
        ? payload.artifacts
        : fallbackArtifacts.artifacts,
    computeResults: payload.computeResults || fallbackArtifacts.computeResults,
    mode: 'gcp',
    gpuModel: payload.gpuModel || 'NVIDIA L4 (GCP Compute Engine)',
    status,
    avgFps,
    onePercentLowFps,
    peakVramGb,
    shaderErrors,
    durationSec: Number(payload.durationSec || 45),
    estimatedCostUsd: costUsd,
    fpsSeries:
      Array.isArray(payload.fpsSeries) && payload.fpsSeries.length > 1
        ? payload.fpsSeries.map(Number)
        : [avgFps],
    summary,
    vmInstanceName: payload.vmInstanceName || previous?.vmInstanceName,
    vmTerminated: payload.vmTerminated ?? true,
    createdAt: previous?.createdAt || new Date().toISOString(),
    completedAt: new Date().toISOString(),
  };

  await saveIssueRun(payload.issueKey, completedRun);
  await addSprintSpendUsd(costUsd);
  await postBenchmarkCommentToJira(payload.issueKey, completedRun);

  return {
    statusCode: 200,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify({ ok: true, status, runId: completedRun.runId }),
  };
}
