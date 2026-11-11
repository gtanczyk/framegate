import Resolver from '@forge/resolver';
import { webTrigger } from '@forge/api';
import { resolveIssuePerformanceSla } from './confluence/slaParser';
import { deleteGcpGpuInstance, dispatchGcpSpotGpuRun } from './gcp/computeClient';
import { createPlaytestBugInJira, postBenchmarkCommentToJira } from './jira/jiraHelpers';
import { createSandboxBenchmarkRun } from './sandbox/demoRuns';
import {
  addSprintSpendUsd,
  getGcpServiceAccountSecret,
  getGpuConfig,
  getIssueRuns,
  getOrCreateCallbackSecret,
  getSprintSpendUsd,
  saveGpuConfig,
  saveIssueRun,
} from './storage/store';
import { GpuBenchmarkRun, GpuConfig, PlaytestBugInput } from './types';
import { handleGpuTelemetryWebtrigger } from './webtrigger/callbackHandler';

const resolver = new Resolver();

async function executeGpuRunForIssue(params: {
  issueKey: string;
  buildId: string;
  postComment?: boolean;
}): Promise<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[]; sprintSpendUsd: number }> {
  const { issueKey, buildId, postComment = true } = params;
  const [{ sla, sceneName }, config, currentSpend] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
    getSprintSpendUsd(),
  ]);

  if (currentSpend >= config.sprintBudgetUsd) {
    throw new Error(
      `Przekroczono budżet GPU sprintu ($${currentSpend.toFixed(2)} / $${config.sprintBudgetUsd.toFixed(2)}). Zwiększ limit w ustawieniach FrameGate.`
    );
  }

  if (config.mode === 'gcp') {
    const saSecret = await getGcpServiceAccountSecret();
    if (!saSecret || !config.gcpProjectId) {
      throw new Error(
        'Tryb Live GCP GPU jest włączony, ale brakuje Project ID lub klucza Service Account JSON w ustawieniach aplikacji.'
      );
    }

    const runId = `run-${Date.now().toString(36)}`;
    const [callbackUrl, callbackSecret] = await Promise.all([
      webTrigger.getUrl('gpu-telemetry-callback'),
      getOrCreateCallbackSecret(),
    ]);

    const { instanceName } = await dispatchGcpSpotGpuRun({
      config,
      serviceAccountRaw: saSecret,
      runId,
      issueKey,
      buildId,
      sceneName,
      callbackUrl,
      callbackSecret,
    });

    const pendingRun: GpuBenchmarkRun = {
      runId,
      issueKey,
      buildId,
      sceneName,
      mode: 'gcp',
      gpuModel: `${config.gpuType.toUpperCase()} (${config.gcpZone})`,
      status: 'RUNNING',
      avgFps: 0,
      onePercentLowFps: 0,
      peakVramGb: 0,
      shaderErrors: 0,
      durationSec: 0,
      estimatedCostUsd: 0,
      fpsSeries: [],
      summary: `Instancja Spot ${instanceName} uruchomiona w strefie ${config.gcpZone}. Trwa renderowanie sceny "${sceneName}" na GPU...`,
      vmInstanceName: instanceName,
      vmTerminated: false,
      createdAt: new Date().toISOString(),
    };

    const runs = await saveIssueRun(issueKey, pendingRun);
    return { run: pendingRun, runs, sprintSpendUsd: currentSpend };
  }

  // Default Zero-Config Demo Sandbox Mode (instant verification for judges & dev testing)
  const sandboxRun = createSandboxBenchmarkRun({
    issueKey,
    buildId,
    sceneName,
    sla,
  });
  const runs = await saveIssueRun(issueKey, sandboxRun);
  const sprintSpendUsd = await addSprintSpendUsd(sandboxRun.estimatedCostUsd);
  if (postComment) {
    await postBenchmarkCommentToJira(issueKey, sandboxRun);
  }
  return { run: sandboxRun, runs, sprintSpendUsd };
}

resolver.define('getIssueDashboard', async ({ payload, context }) => {
  const issueKey =
    (payload as { issueKey?: string })?.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'GAME-142';

  const [{ sla, sceneName, issueSummary }, config, sprintSpendUsd] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
    getSprintSpendUsd(),
  ]);

  let runs = await getIssueRuns(issueKey);
  // Seed initial showcase runs (#141 regression & #142 fix) on first open in sandbox mode so UI is immediately rich
  if (runs.length === 0 && config.mode === 'sandbox') {
    const broken = createSandboxBenchmarkRun({
      issueKey,
      buildId: 'build-141',
      sceneName,
      sla,
    });
    await saveIssueRun(issueKey, broken);
    const fixed = createSandboxBenchmarkRun({
      issueKey,
      buildId: 'build-142',
      sceneName,
      sla,
    });
    runs = await saveIssueRun(issueKey, fixed);
  }

  return {
    issueKey,
    issueSummary,
    sceneName,
    sla,
    config,
    sprintSpendUsd,
    runs,
  };
});

resolver.define('triggerGpuRun', async ({ payload, context }) => {
  const p = (payload || {}) as { issueKey?: string; buildId?: string; postComment?: boolean };
  const issueKey =
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'GAME-142';
  const buildId = p.buildId || 'build-142';

  return executeGpuRunForIssue({
    issueKey,
    buildId,
    postComment: p.postComment ?? true,
  });
});

resolver.define('capturePlaytestBug', async ({ payload, context }) => {
  const p = (payload || {}) as Partial<PlaytestBugInput>;
  const issueKey =
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'GAME-142';

  return createPlaytestBugInJira({
    issueKey,
    buildId: p.buildId || 'build-142',
    sceneName: p.sceneName || 'Mroczne Bagna',
    coordinates: p.coordinates || 'x:142.0, y:18.0, z:-89.2',
    observedFps: Number(p.observedFps ?? 78),
    note: p.note || 'Artefakt oświetlenia / weryfikacja z chmurowego GPU',
  });
});

resolver.define('stopGpuInstance', async ({ payload }) => {
  const { issueKey, runId } = (payload || {}) as { issueKey: string; runId: string };
  const [config, saSecret, runs] = await Promise.all([
    getGpuConfig(),
    getGcpServiceAccountSecret(),
    getIssueRuns(issueKey),
  ]);

  const target = runs.find((r) => r.runId === runId);
  if (target?.mode === 'gcp' && target.vmInstanceName && saSecret && config.gcpProjectId) {
    await deleteGcpGpuInstance({
      config,
      serviceAccountRaw: saSecret,
      instanceName: target.vmInstanceName,
    });
  }

  if (target) {
    target.vmTerminated = true;
    if (target.status === 'RUNNING') {
      target.status = 'BLOCK';
      target.summary = 'Sesja GPU zatrzymana ręcznie przez użytkownika — naliczanie kosztów wstrzymane.';
    }
    const updated = await saveIssueRun(issueKey, target);
    return { ok: true, runs: updated };
  }
  return { ok: true, runs };
});

resolver.define('getAdminConfig', async () => {
  const [config, sprintSpendUsd] = await Promise.all([getGpuConfig(), getSprintSpendUsd()]);
  let webtriggerUrl = '';
  try {
    webtriggerUrl = await webTrigger.getUrl('gpu-telemetry-callback');
  } catch {
    webtriggerUrl = 'Dostępny po wdrożeniu na instancję Jira';
  }
  return {
    config: { ...config, webtriggerUrl },
    sprintSpendUsd,
  };
});

resolver.define('saveAdminConfig', async ({ payload }) => {
  const { config, serviceAccountJson } = (payload || {}) as {
    config: Partial<GpuConfig>;
    serviceAccountJson?: string;
  };
  const saved = await saveGpuConfig(config, serviceAccountJson);
  let webtriggerUrl = '';
  try {
    webtriggerUrl = await webTrigger.getUrl('gpu-telemetry-callback');
  } catch {
    // ignore outside deployed context
  }
  return { config: { ...saved, webtriggerUrl } };
});

export const uiHandler = resolver.getDefinitions();

export const webtriggerHandler = handleGpuTelemetryWebtrigger;

/**
 * Rovo Agent & Atlassian MCP Action 1: Trigger GPU Benchmark for a Jira Issue
 */
export async function runGpuActionFn(payload: { issueKey?: string; buildId?: string }) {
  const issueKey = (payload?.issueKey || 'GAME-142').trim().toUpperCase();
  const buildId = (payload?.buildId || 'build-142').trim();
  const result = await executeGpuRunForIssue({ issueKey, buildId, postComment: true });
  return {
    issueKey,
    buildId,
    status: result.run.status,
    avgFps: result.run.avgFps,
    onePercentLowFps: result.run.onePercentLowFps,
    peakVramGb: result.run.peakVramGb,
    shaderErrors: result.run.shaderErrors,
    gpuModel: result.run.gpuModel,
    summary: result.run.summary,
  };
}

/**
 * Rovo Agent & Atlassian MCP Action 2: Get Latest GPU Report & Confluence SLA Context
 */
export async function getReportActionFn(payload: { issueKey?: string }) {
  const issueKey = (payload?.issueKey || 'GAME-142').trim().toUpperCase();
  const [{ sla, sceneName, issueSummary }, runs, sprintSpendUsd] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getIssueRuns(issueKey),
    getSprintSpendUsd(),
  ]);
  return {
    issueKey,
    issueSummary,
    sceneName,
    sla,
    sprintSpendUsd,
    latestRun: runs[0] || null,
    recentRunCount: runs.length,
  };
}

/**
 * Rovo Agent & Atlassian MCP Action 3: Capture a Playtest Bug Sub-task into Jira
 */
export async function captureBugActionFn(payload: {
  issueKey?: string;
  buildId?: string;
  coordinates?: string;
  observedFps?: number;
  note?: string;
}) {
  const issueKey = (payload?.issueKey || 'GAME-142').trim().toUpperCase();
  const { sceneName } = await resolveIssuePerformanceSla(issueKey);
  return createPlaytestBugInJira({
    issueKey,
    buildId: payload?.buildId || 'build-142',
    sceneName,
    coordinates: payload?.coordinates || 'x:142.0, y:18.0, z:-89.2',
    observedFps: Number(payload?.observedFps ?? 28),
    note: payload?.note || 'Zgłoszono przez Rovo / MCP podczas weryfikacji GPU',
  });
}
