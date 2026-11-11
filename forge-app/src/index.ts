import Resolver from '@forge/resolver';
import { webTrigger } from '@forge/api';
import {
  synthesizeExecutionPlanLocally,
  synthesizeGpuExecutionPlan,
} from './agent/intentPlanner';
import {
  resolveConfluencePageSlaAndIssue,
  resolveIssuePerformanceSla,
} from './confluence/slaParser';
import { deleteGcpGpuInstance, dispatchGcpSpotGpuRun } from './gcp/computeClient';
import { createPlaytestBugInJira, postBenchmarkCommentToJira } from './jira/jiraHelpers';
import { evaluateWorkflowTransitionGate } from './jira/workflowValidator';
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
import { GpuBenchmarkRun, GpuConfig, PerformanceSla, PlaytestBugInput } from './types';
import { handleGpuTelemetryWebtrigger, WebtriggerRequest } from './webtrigger/callbackHandler';

const resolver = new Resolver();

async function seedDefaultShowcaseRuns(params: {
  issueKey: string;
  sceneName: string;
  sla: PerformanceSla;
  config: GpuConfig;
}): Promise<GpuBenchmarkRun[]> {
  const { issueKey, sceneName, sla, config } = params;
  const brokenPlan = synthesizeExecutionPlanLocally({
    intent:
      'Odpal build-141 na scenie bagien, zrób porównanie screenshotów Before/After i sprawdź budżet 60 FPS z Confluence',
    issueKey,
    buildId: 'build-141',
    sceneName,
    sla,
    config,
    originSurface: 'jira',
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
    intent:
      'Zweryfikuj zoptymalizowany shader w build-142: zbierz screenshoty 1080p, nagraj 6s wideo przelotu kamery i wystaw werdykt na Jira Workflow oraz Bitbucket PR',
    issueKey,
    buildId: 'build-142',
    sceneName,
    sla,
    config,
    originSurface: 'jira',
  });
  return saveIssueRun(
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

async function executeGpuRunForIssue(params: {
  issueKey: string;
  buildId?: string;
  intent?: string;
  originSurface?: 'jira' | 'confluence' | 'bitbucket' | 'rovo' | 'mcp';
  postComment?: boolean;
}): Promise<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[]; sprintSpendUsd: number }> {
  const { issueKey, intent, originSurface = 'jira', postComment = true } = params;
  const [{ sla, sceneName }, config, currentSpend, saSecret] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
    getSprintSpendUsd(),
    getGcpServiceAccountSecret(),
  ]);

  if (currentSpend >= config.sprintBudgetUsd) {
    throw new Error(
      `Przekroczono budżet GPU sprintu ($${currentSpend.toFixed(2)} / $${config.sprintBudgetUsd.toFixed(2)}). Zwiększ limit w ustawieniach FrameGate.`
    );
  }

  const plan = await synthesizeGpuExecutionPlan({
    intent:
      intent ||
      `Zweryfikuj ${params.buildId || 'build-142'} na scenie "${sceneName}" pod kątem SLA i zbierz screenshoty oraz telemetrię GPU`,
    issueKey,
    buildId: params.buildId,
    sceneName,
    sla,
    config,
    originSurface,
    serviceAccountRaw: saSecret,
  });

  const resolvedBuildId = plan.packaging.sourceRef;

  if (config.mode === 'gcp') {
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
      buildId: resolvedBuildId,
      sceneName,
      callbackUrl,
      callbackSecret,
      plan,
    });

    const pendingRun: GpuBenchmarkRun = {
      runId,
      issueKey,
      buildId: resolvedBuildId,
      sceneName,
      intent: plan.intent,
      plan,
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
      summary: `Agent spakował "${plan.packaging.detectedRuntime}" i uruchomił maszynę Spot ${instanceName}. Zbierane artefakty: [${plan.requestedArtifacts.join(', ')}]...`,
      vmInstanceName: instanceName,
      vmTerminated: false,
      createdAt: new Date().toISOString(),
    };

    const runs = await saveIssueRun(issueKey, pendingRun);
    return { run: pendingRun, runs, sprintSpendUsd: currentSpend };
  }

  // Zero-Config Demo Sandbox Mode — executes synthesized NL plan immediately
  const sandboxRun = createSandboxBenchmarkRun({
    issueKey,
    buildId: resolvedBuildId,
    sceneName,
    sla,
    intent: plan.intent,
    plan,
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
  if (runs.length === 0 && config.mode === 'sandbox') {
    runs = await seedDefaultShowcaseRuns({ issueKey, sceneName, sla, config });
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

resolver.define('previewIntentPlan', async ({ payload, context }) => {
  const p = (payload || {}) as { issueKey?: string; buildId?: string; intent?: string };
  const issueKey =
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'GAME-142';
  const [{ sla, sceneName }, config] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
  ]);
  const plan = synthesizeExecutionPlanLocally({
    intent: p.intent || '',
    issueKey,
    buildId: p.buildId,
    sceneName,
    sla,
    config,
    originSurface: 'jira',
  });
  return { plan };
});

resolver.define('getConfluenceMacroData', async ({ payload, context }) => {
  const p = (payload || {}) as { issueKeyOverride?: string };
  const pageId = (
    context as { extension?: { content?: { id?: string } } }
  )?.extension?.content?.id;

  const [pageContext, config] = await Promise.all([
    resolveConfluencePageSlaAndIssue(pageId),
    getGpuConfig(),
  ]);

  const issueKey = (p.issueKeyOverride || pageContext.detectedIssueKey || 'GAME-142')
    .trim()
    .toUpperCase();
  const { sceneName, issueSummary } = await resolveIssuePerformanceSla(issueKey);

  let runs = await getIssueRuns(issueKey);
  if (runs.length === 0 && config.mode === 'sandbox') {
    runs = await seedDefaultShowcaseRuns({
      issueKey,
      sceneName,
      sla: pageContext.sla,
      config,
    });
  }

  return {
    pageId: pageId || '',
    pageTitle: pageContext.pageTitle,
    issueKey,
    issueSummary,
    sceneName,
    sla: pageContext.sla,
    mode: config.mode,
    runs,
  };
});

resolver.define('triggerGpuRun', async ({ payload, context }) => {
  const p = (payload || {}) as {
    issueKey?: string;
    buildId?: string;
    intent?: string;
    originSurface?: 'jira' | 'confluence';
    postComment?: boolean;
  };
  const issueKey =
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'GAME-142';

  return executeGpuRunForIssue({
    issueKey,
    buildId: p.buildId,
    intent: p.intent,
    originSurface: p.originSurface || 'jira',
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
  const [config, sprintSpendUsd, callbackSecret] = await Promise.all([
    getGpuConfig(),
    getSprintSpendUsd(),
    getOrCreateCallbackSecret(),
  ]);
  let webtriggerUrl = '';
  try {
    webtriggerUrl = await webTrigger.getUrl('gpu-telemetry-callback');
  } catch {
    webtriggerUrl = 'Dostępny po wdrożeniu na instancję Jira';
  }
  return {
    config: { ...config, webtriggerUrl, callbackSecret },
    sprintSpendUsd,
  };
});

resolver.define('saveAdminConfig', async ({ payload }) => {
  const { config, serviceAccountJson } = (payload || {}) as {
    config: Partial<GpuConfig>;
    serviceAccountJson?: string;
  };
  const [saved, callbackSecret] = await Promise.all([
    saveGpuConfig(config, serviceAccountJson),
    getOrCreateCallbackSecret(),
  ]);
  let webtriggerUrl = '';
  try {
    webtriggerUrl = await webTrigger.getUrl('gpu-telemetry-callback');
  } catch {
    // ignore outside deployed context
  }
  return { config: { ...saved, webtriggerUrl, callbackSecret } };
});

export const uiHandler = resolver.getDefinitions();

export async function webtriggerHandler(req: WebtriggerRequest) {
  return handleGpuTelemetryWebtrigger(req, ({ issueKey, buildId, intent, originSurface }) =>
    executeGpuRunForIssue({ issueKey, buildId, intent, originSurface, postComment: true })
  );
}

/**
 * Jira Workflow Validator (`jira:workflowValidator`)
 * Blocks moving an issue to Done / Ready for Release if the latest GPU execution failed SLA.
 */
export async function workflowGateFn(event: { issue?: { key?: string } }) {
  const issueKey = (event?.issue?.key || 'GAME-142').trim().toUpperCase();
  const [runs, { sla }] = await Promise.all([
    getIssueRuns(issueKey),
    resolveIssuePerformanceSla(issueKey),
  ]);
  return evaluateWorkflowTransitionGate(issueKey, runs, sla);
}

/**
 * Primary Agentic Rovo & MCP Action: Orchestrate Cloud GPU Task from Natural Language Intent
 */
export async function orchestrateIntentFn(payload: {
  issueKey?: string;
  intent?: string;
  buildId?: string;
}) {
  const issueKey = (payload?.issueKey || 'GAME-142').trim().toUpperCase();
  const result = await executeGpuRunForIssue({
    issueKey,
    buildId: payload?.buildId,
    intent:
      payload?.intent ||
      `Uruchom weryfikację GPU dla ${issueKey}, zbierz screenshoty oraz metryki i oceń zgodność z SLA`,
    originSurface: 'rovo',
    postComment: true,
  });
  return {
    issueKey,
    buildId: result.run.buildId,
    status: result.run.status,
    workloadKind: result.run.plan?.workloadKind,
    packaging: result.run.plan?.packaging,
    requestedArtifacts: result.run.plan?.requestedArtifacts,
    deliveryTargets: result.run.plan?.deliveryTargets,
    artifacts: result.run.artifacts,
    computeResults: result.run.computeResults,
    avgFps: result.run.avgFps,
    onePercentLowFps: result.run.onePercentLowFps,
    peakVramGb: result.run.peakVramGb,
    summary: result.run.summary,
  };
}

/**
 * Rovo Agent & Atlassian MCP Action: Trigger GPU Benchmark for a Jira Issue
 */
export async function runGpuActionFn(payload: {
  issueKey?: string;
  buildId?: string;
  intent?: string;
}) {
  return orchestrateIntentFn(payload);
}

/**
 * Rovo Agent & Atlassian MCP Action: Get Latest GPU Report & Confluence SLA Context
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
 * Rovo Agent & Atlassian MCP Action: Capture a Playtest Bug Sub-task into Jira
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
