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
import {
  deleteGcpGpuInstance,
  dispatchGcpSpotGpuRun,
  mintGcpAccessToken,
} from './gcp/computeClient';
import {
  createPlaytestBugInJira,
  postBenchmarkCommentToJira,
  uploadArtifactsToJiraIssue,
} from './jira/jiraHelpers';
import { evaluateWorkflowTransitionGate } from './jira/workflowValidator';
import { createSandboxBenchmarkRun } from './sandbox/demoRuns';
import {
  addSprintSpendUsd,
  clearIssueRuns,
  getGcpServiceAccountSecret,
  getGpuConfig,
  getIssueRuns,
  getOrCreateCallbackSecret,
  getProjectSpendBreakdown,
  getRecentFleetRuns,
  getSprintSpendUsd,
  resetWorkspaceBillingCycle,
  saveGpuConfig,
  saveIssueRun,
} from './storage/store';
import { GpuBenchmarkRun, GpuConfig, PlaytestBugInput } from './types';
import { handleGpuTelemetryWebtrigger, WebtriggerRequest } from './webtrigger/callbackHandler';

const resolver = new Resolver();

async function executeGpuRunForIssue(params: {
  issueKey: string;
  buildId?: string;
  intent?: string;
  originSurface?: 'jira' | 'confluence' | 'bitbucket' | 'rovo' | 'mcp';
  postComment?: boolean;
}): Promise<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[]; sprintSpendUsd: number }> {
  const { issueKey, intent, originSurface = 'jira', postComment = true } = params;
  const normalizedKey = issueKey.trim().toUpperCase();
  const [{ sla, sceneName }, config, currentSpend, saSecret, recentFleet] = await Promise.all([
    resolveIssuePerformanceSla(normalizedKey),
    getGpuConfig(),
    getSprintSpendUsd(),
    getGcpServiceAccountSecret(),
    getRecentFleetRuns(),
  ]);

  if (config.hardCapStop !== false && currentSpend >= config.sprintBudgetUsd) {
    throw new Error(
      `Monthly GPU budget hard cap reached ($${currentSpend.toFixed(2)} / $${config.sprintBudgetUsd.toFixed(2)}). Increase the cycle budget or reset spend in FrameGate Compute & FinOps.`
    );
  }

  const activeRunningCount = recentFleet.filter(
    (r) => r.status === 'RUNNING' && !r.vmTerminated
  ).length;
  const maxConc = config.maxConcurrentVms ?? 4;
  if (activeRunningCount >= maxConc) {
    throw new Error(
      `Concurrent Spot GPU quota reached (${activeRunningCount}/${maxConc} active VMs). Wait for an active run to finish or force-terminate a VM in Admin.`
    );
  }

  const plan = await synthesizeGpuExecutionPlan({
    intent:
      intent ||
      `Verify ${params.buildId || 'candidate/head'} on "${sceneName}" against Confluence GPU SLA and collect visual/telemetry evidence`,
    issueKey: normalizedKey,
    buildId: params.buildId,
    sceneName,
    sla,
    config,
    originSurface,
    serviceAccountRaw: saSecret,
  });

  const maxPerRun = config.maxCostPerRunUsd ?? 0.35;
  if ((plan.estimatedCostUsd ?? 0.012) > maxPerRun) {
    throw new Error(
      `Estimated run cost ($${(plan.estimatedCostUsd ?? 0.012).toFixed(3)}) exceeds per-run FinOps ceiling ($${maxPerRun.toFixed(2)}).`
    );
  }

  const resolvedBuildId = plan.packaging.sourceRef;

  if (config.mode === 'gcp') {
    if (!saSecret || !config.gcpProjectId) {
      throw new Error(
        'BYOC Customer Cloud mode is enabled, but GCP Project ID or Service Account JSON key is missing in FrameGate Compute & FinOps.'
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
      issueKey: normalizedKey,
      buildId: resolvedBuildId,
      sceneName,
      callbackUrl,
      callbackSecret,
      plan,
    });

    const pendingRun: GpuBenchmarkRun = {
      runId,
      issueKey: normalizedKey,
      buildId: resolvedBuildId,
      sceneName,
      intent: plan.intent,
      plan,
      mode: 'gcp',
      gpuModel: `${config.gpuType.toUpperCase()} (${config.gcpZone} · Spot)`,
      status: 'RUNNING',
      avgFps: 0,
      onePercentLowFps: 0,
      peakVramGb: 0,
      shaderErrors: 0,
      durationSec: 0,
      estimatedCostUsd: plan.estimatedCostUsd ?? 0.012,
      fpsSeries: [],
      summary: `Provisioned ephemeral Spot instance ${instanceName} (hard TTL ${plan.ttlSeconds ?? config.defaultTtlMinutes * 60}s) with "${plan.packaging.detectedRuntime}". Collecting [${plan.requestedArtifacts.join(', ')}]...`,
      vmInstanceName: instanceName,
      vmTerminated: false,
      createdAt: new Date().toISOString(),
    };

    const runs = await saveIssueRun(normalizedKey, pendingRun);
    return { run: pendingRun, runs, sprintSpendUsd: currentSpend };
  }

  // Evaluation Sandbox Mode — executes synthesized NL plan immediately & attaches real PNG/JSON evidence to Jira
  const sandboxRun = createSandboxBenchmarkRun({
    issueKey: normalizedKey,
    buildId: resolvedBuildId,
    sceneName,
    sla,
    intent: plan.intent,
    plan,
  });

  if (sandboxRun.artifacts && sandboxRun.artifacts.length > 0) {
    sandboxRun.artifacts = await uploadArtifactsToJiraIssue(normalizedKey, sandboxRun.artifacts);
  }

  const runs = await saveIssueRun(normalizedKey, sandboxRun);
  const sprintSpendUsd = await addSprintSpendUsd(sandboxRun.estimatedCostUsd, normalizedKey);
  if (postComment) {
    await postBenchmarkCommentToJira(normalizedKey, sandboxRun);
  }
  return { run: sandboxRun, runs, sprintSpendUsd };
}

resolver.define('getIssueDashboard', async ({ payload, context }) => {
  const issueKey = (
    (payload as { issueKey?: string })?.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'ENG-142'
  )
    .trim()
    .toUpperCase();

  const [{ sla, sceneName, issueSummary }, config, sprintSpendUsd, runs] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
    getSprintSpendUsd(),
    getIssueRuns(issueKey),
  ]);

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

resolver.define('clearIssueRuns', async ({ payload, context }) => {
  const issueKey = (
    (payload as { issueKey?: string })?.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'ENG-142'
  )
    .trim()
    .toUpperCase();
  await clearIssueRuns(issueKey);
  return { ok: true, runs: [] };
});

resolver.define('previewIntentPlan', async ({ payload, context }) => {
  const p = (payload || {}) as { issueKey?: string; buildId?: string; intent?: string };
  const issueKey = (
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'ENG-142'
  )
    .trim()
    .toUpperCase();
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

  const issueKey = (p.issueKeyOverride || pageContext.detectedIssueKey || 'ENG-142')
    .trim()
    .toUpperCase();
  const [{ sceneName, issueSummary }, runs] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getIssueRuns(issueKey),
  ]);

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
    'ENG-142';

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
  const issueKey = (
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'ENG-142'
  )
    .trim()
    .toUpperCase();

  return createPlaytestBugInJira({
    issueKey,
    buildId: p.buildId || 'candidate/head',
    sceneName: p.sceneName || 'harbor_dock_pbr',
    coordinates: p.coordinates || '00:04.2 (x:142.0, y:18.0, z:-89.2)',
    observedFps: Number(p.observedFps ?? 28),
    note: p.note || 'GPU verification regression captured from FrameGate evidence',
  });
});

resolver.define('stopGpuInstance', async ({ payload }) => {
  const { issueKey, runId } = (payload || {}) as { issueKey: string; runId: string };
  const normalizedKey = (issueKey || 'ENG-142').trim().toUpperCase();
  const [config, saSecret, runs] = await Promise.all([
    getGpuConfig(),
    getGcpServiceAccountSecret(),
    getIssueRuns(normalizedKey),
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
      target.summary = 'Spot GPU instance force-terminated by administrator — billing stopped immediately.';
    }
    const [updated, recentFleetRuns] = await Promise.all([
      saveIssueRun(normalizedKey, target),
      getRecentFleetRuns(),
    ]);
    return { ok: true, runs: updated, recentFleetRuns };
  }
  const recentFleetRuns = await getRecentFleetRuns();
  return { ok: true, runs, recentFleetRuns };
});

resolver.define('getAdminConfig', async () => {
  const [config, sprintSpendUsd, callbackSecret, recentFleetRuns, projectSpend] = await Promise.all([
    getGpuConfig(),
    getSprintSpendUsd(),
    getOrCreateCallbackSecret(),
    getRecentFleetRuns(),
    getProjectSpendBreakdown(),
  ]);
  let webtriggerUrl = '';
  try {
    webtriggerUrl = await webTrigger.getUrl('gpu-telemetry-callback');
  } catch {
    webtriggerUrl = 'Provisioned automatically when deployed on Atlassian Cloud';
  }
  return {
    config: { ...config, webtriggerUrl, callbackSecret },
    sprintSpendUsd,
    recentFleetRuns,
    projectSpend,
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

resolver.define('verifyCloudConnection', async ({ payload }) => {
  const p = (payload || {}) as {
    gcpProjectId?: string;
    gcpZone?: string;
    gpuType?: string;
    serviceAccountJson?: string;
  };
  const [storedConfig, storedSecret] = await Promise.all([
    getGpuConfig(),
    getGcpServiceAccountSecret(),
  ]);
  const projectId = (p.gcpProjectId ?? storedConfig.gcpProjectId).trim();
  const zone = (p.gcpZone ?? storedConfig.gcpZone).trim() || 'us-central1-a';
  const gpuType = p.gpuType || storedConfig.gpuType;
  const rawSecret =
    p.serviceAccountJson && p.serviceAccountJson.trim().length > 10
      ? p.serviceAccountJson.trim()
      : storedSecret;

  if (!rawSecret || !projectId) {
    return {
      ok: true,
      mode: 'sandbox',
      message: `Evaluation Sandbox active — ready for instant polymorphic runs ($0 cloud setup). Provide a GCP Project ID and Service Account JSON to switch to BYOC Spot ${gpuType.toUpperCase()} in ${zone}.`,
    };
  }

  try {
    const token = await mintGcpAccessToken(rawSecret);
    const zoneUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
      projectId
    )}/zones/${encodeURIComponent(zone)}`;
    const res = await fetch(zoneUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const txt = await res.text();
      return {
        ok: false,
        mode: 'byoc',
        message: `OAuth2 token minted, but Compute Engine zone check returned HTTP ${res.status}: ${txt.slice(0, 160)}`,
      };
    }
    return {
      ok: true,
      mode: 'byoc',
      message: `Verified IAM & Compute Engine access on project "${projectId}" (${zone}) for Spot ${gpuType.toUpperCase()} with hypervisor TTL auto-delete.`,
    };
  } catch (err) {
    return {
      ok: false,
      mode: 'byoc',
      message: err instanceof Error ? err.message : 'GCP IAM verification failed.',
    };
  }
});

resolver.define('resetBillingCycle', async () => {
  await resetWorkspaceBillingCycle();
  return { ok: true, sprintSpendUsd: 0, projectSpend: [] };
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
  const issueKey = (event?.issue?.key || 'ENG-142').trim().toUpperCase();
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
  const issueKey = (payload?.issueKey || 'ENG-142').trim().toUpperCase();
  const result = await executeGpuRunForIssue({
    issueKey,
    buildId: payload?.buildId,
    intent:
      payload?.intent ||
      `Run Cloud GPU verification for ${issueKey}, collect visual/compute artifacts, and evaluate Confluence SLA compliance`,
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
    estimatedCostUsd: result.run.estimatedCostUsd,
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
  const issueKey = (payload?.issueKey || 'ENG-142').trim().toUpperCase();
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
 * Rovo Agent & Atlassian MCP Action: Capture a Defect Sub-task into Jira
 */
export async function captureBugActionFn(payload: {
  issueKey?: string;
  buildId?: string;
  coordinates?: string;
  observedFps?: number;
  note?: string;
}) {
  const issueKey = (payload?.issueKey || 'ENG-142').trim().toUpperCase();
  const { sceneName } = await resolveIssuePerformanceSla(issueKey);
  return createPlaytestBugInJira({
    issueKey,
    buildId: payload?.buildId || 'candidate/head',
    sceneName,
    coordinates: payload?.coordinates || '00:04.2 (x:142.0, y:18.0, z:-89.2)',
    observedFps: Number(payload?.observedFps ?? 28),
    note: payload?.note || 'Regression filed via Rovo / Atlassian MCP from Cloud GPU evidence',
  });
}
