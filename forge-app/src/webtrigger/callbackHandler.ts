import { resolveIssuePerformanceSla } from '../confluence/slaParser';
import { verifyCallbackSignature } from '../gcp/computeClient';
import { postBenchmarkCommentToJira } from '../jira/jiraHelpers';
import { evaluateRunAgainstSla } from '../sandbox/demoRuns';
import {
  addSprintSpendUsd,
  getIssueRuns,
  getOrCreateCallbackSecret,
  saveIssueRun,
} from '../storage/store';
import { GpuBenchmarkRun } from '../types';

interface WebtriggerRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: string;
}

interface IncomingGpuTelemetry {
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName?: string;
  gpuModel?: string;
  avgFps: number;
  onePercentLowFps: number;
  peakVramGb: number;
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

export async function handleGpuTelemetryWebtrigger(req: WebtriggerRequest) {
  const rawBody = req.body || '';
  const signature = getHeader(req.headers, 'x-framegate-signature');
  const secret = await getOrCreateCallbackSecret();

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
  const sceneName = payload.sceneName || previous?.sceneName || resolvedScene;

  const { status, summary } = evaluateRunAgainstSla(
    {
      avgFps: Number(payload.avgFps),
      onePercentLowFps: Number(payload.onePercentLowFps),
      peakVramGb: Number(payload.peakVramGb),
      shaderErrors: Number(payload.shaderErrors || 0),
    },
    sla,
    payload.buildId,
    sceneName
  );

  const costUsd = Number(payload.estimatedCostUsd ?? 0.012);
  const completedRun: GpuBenchmarkRun = {
    runId: payload.runId,
    issueKey: payload.issueKey,
    buildId: payload.buildId,
    sceneName,
    mode: 'gcp',
    gpuModel: payload.gpuModel || 'NVIDIA L4 (GCP Compute Engine)',
    status,
    avgFps: Number(payload.avgFps),
    onePercentLowFps: Number(payload.onePercentLowFps),
    peakVramGb: Number(payload.peakVramGb),
    shaderErrors: Number(payload.shaderErrors || 0),
    durationSec: Number(payload.durationSec || 45),
    estimatedCostUsd: costUsd,
    fpsSeries:
      Array.isArray(payload.fpsSeries) && payload.fpsSeries.length > 1
        ? payload.fpsSeries.map(Number)
        : [payload.avgFps],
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
