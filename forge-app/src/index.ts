import Resolver from '@forge/resolver';
import { AsyncEvent, Queue } from '@forge/events';
import { randomBytes } from 'node:crypto';
import { webTrigger } from '@forge/api';
import { synthesizeGpuExecutionPlan, verifyAnthropicPlannerKey } from './agent/intentPlanner';
import {
  resolveConfluencePageSlaAndIssue,
  resolveIssuePerformanceSla,
} from './confluence/slaParser';
import {
  deleteGcpGpuInstance,
  dispatchGcpSpotGpuRun,
  isCpuTier,
  mintGcpAccessToken,
} from './gcp/computeClient';
import { checkGpuQuota } from './gcp/quotaCheck';
import { deleteRunVmBestEffort } from './gcp/vmCleanup';
import { blockStaleRun, staleRunReason } from './runs/staleRuns';
import { refreshSerialTail, serialExcerpt, serialRefreshDue } from './runs/serialLog';
import {
  createPlaytestBugInJira,
  postBenchmarkCommentToJira,
  readAttachmentAsDataUrl,
  uploadArtifactsToJiraIssue,
} from './jira/jiraHelpers';
import { evaluateWorkflowTransitionGate } from './jira/workflowValidator';
import { createSandboxBenchmarkRun } from './sandbox/demoRuns';
import {
  clearIssueRuns,
  getAnthropicApiKey,
  getGcpServiceAccountSecret,
  getGpuConfig,
  getIssueRuns,
  getOrCreateCallbackSecret,
  getProjectRepoToken,
  plannerRegistry,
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

type OriginSurface = 'jira' | 'confluence' | 'bitbucket' | 'rovo' | 'mcp';

interface QueuedRun extends Record<string, unknown> {
  runId: string;
  issueKey: string;
  buildId?: string;
  intent: string;
  originSurface: OriginSurface;
  postComment: boolean;
}

const PLAN_QUEUE_KEY = 'framegate-plan-queue';
const planQueue = new Queue<QueuedRun>({ key: PLAN_QUEUE_KEY });

/**
 * Accepts a GPU run request. Guardrails are checked synchronously; planning (Claude Managed
 * Agent) and VM dispatch take longer than a Forge resolver may run, so they continue in the
 * `framegate-plan-queue` consumer while the run is shown as RUNNING / planning.
 */
async function executeGpuRunForIssue(params: {
  issueKey: string;
  buildId?: string;
  intent?: string;
  originSurface?: OriginSurface;
  postComment?: boolean;
}): Promise<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[]; sprintSpendUsd: number }> {
  const { issueKey, originSurface = 'jira', postComment = true } = params;
  const normalizedKey = issueKey.trim().toUpperCase();
  const intent = (params.intent || '').trim();
  if (!intent) {
    throw new Error('Describe what to verify on the GPU (the intent is empty).');
  }

  const [{ sceneName }, config, currentSpend, saSecret, anthropicApiKey, storedFleet] =
    await Promise.all([
      resolveIssuePerformanceSla(normalizedKey),
      getGpuConfig(),
      getSprintSpendUsd(),
      getGcpServiceAccountSecret(),
      getAnthropicApiKey(),
      getRecentFleetRuns(),
    ]);

  if (!anthropicApiKey) {
    throw new Error(
      'ANTHROPIC_API_KEY is not configured for this Jira site. A Jira administrator must save their own Anthropic API key in Jira Settings -> Apps -> FrameGate Compute & FinOps (stored encrypted per installation; zero vendor infrastructure).'
    );
  }

  if (config.hardCapStop !== false && currentSpend >= config.sprintBudgetUsd) {
    throw new Error(
      `Monthly GPU budget hard cap reached ($${currentSpend.toFixed(2)} / $${config.sprintBudgetUsd.toFixed(2)}). Increase the cycle budget or reset spend in FrameGate Compute & FinOps.`
    );
  }

  const recentFleet = await reapStaleRuns(storedFleet, config);
  const activeRunningCount = recentFleet.filter(
    (r) => r.status === 'RUNNING' && !r.vmTerminated
  ).length;
  const maxConc = config.maxConcurrentVms ?? 4;
  if (activeRunningCount >= maxConc) {
    throw new Error(
      `Concurrent Spot GPU quota reached (${activeRunningCount}/${maxConc} active VMs). Wait for an active run to finish or force-terminate a VM in Admin.`
    );
  }

  if (config.mode === 'gcp' && (!saSecret || !config.gcpProjectId)) {
    throw new Error(
      'BYOC Customer Cloud mode is enabled, but GCP Project ID or Service Account JSON key is missing in FrameGate Compute & FinOps.'
    );
  }

  const runId = `run-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  const pendingRun: GpuBenchmarkRun = {
    runId,
    issueKey: normalizedKey,
    buildId: params.buildId?.trim() || 'candidate/head',
    sceneName,
    intent,
    mode: config.mode,
    simulated: config.mode !== 'gcp' ? true : undefined,
    gpuModel:
      config.mode === 'gcp'
        ? `${isCpuTier(config) ? 'CPU · software Vulkan' : config.gpuType.toUpperCase()} (${config.gcpZone} · Spot, pending)`
        : 'Evaluation Sandbox (no GPU)',
    status: 'RUNNING',
    phase: 'planning',
    avgFps: 0,
    onePercentLowFps: 0,
    peakVramGb: 0,
    shaderErrors: 0,
    durationSec: 0,
    estimatedCostUsd: 0,
    fpsSeries: [],
    summary: 'Planning the run with the Claude managed agent...',
    // No VM exists yet; the concurrency guard only counts runs with a live VM.
    vmTerminated: true,
    createdAt: new Date().toISOString(),
  };
  const runs = await saveIssueRun(normalizedKey, pendingRun);

  await planQueue.push({
    body: {
      runId,
      issueKey: normalizedKey,
      buildId: params.buildId?.trim() || undefined,
      intent,
      originSurface,
      postComment,
    },
  });

  return { run: pendingRun, runs, sprintSpendUsd: currentSpend };
}

/**
 * Blocks RUNNING runs that can no longer finish (VM gone past its TTL without a
 * callback, or a lost planning event) and returns the list with those runs updated.
 */
async function reapStaleRuns(
  runs: GpuBenchmarkRun[],
  config: GpuConfig
): Promise<GpuBenchmarkRun[]> {
  const result: GpuBenchmarkRun[] = [];
  let saSecret: string | undefined | null = null;
  const serviceAccount = async () => {
    if (saSecret === null) saSecret = (await getGcpServiceAccountSecret()) || undefined;
    return saSecret;
  };
  for (const run of runs) {
    const reason = staleRunReason(run, config);
    if (!reason) {
      if (serialRefreshDue(run)) {
        const refreshed = await refreshSerialTail(run, config, await serviceAccount());
        await saveIssueRun(run.issueKey, refreshed);
        result.push(refreshed);
      } else {
        result.push(run);
      }
      continue;
    }
    const excerpt = run.mode === 'gcp' ? serialExcerpt(run.serialTail) : '';
    const blocked = blockStaleRun(run, excerpt ? `${reason} Last VM serial output: ${excerpt}` : reason);
    console.warn(`[FrameGate] Blocking stale run ${run.runId} on ${run.issueKey}: ${reason}`);
    if (run.mode === 'gcp' && run.serialTail) {
      try {
        blocked.artifacts = await uploadArtifactsToJiraIssue(run.issueKey, [
          {
            kind: 'logs',
            title: `VM serial console: ${run.vmInstanceName}`,
            description: 'Serial port 1 tail read from GCP while the run was RUNNING.',
            mimeType: 'text/plain',
            filename: `framegate-serial-${run.vmInstanceName}.log`,
            base64Data: Buffer.from(run.serialTail, 'utf8').toString('base64'),
          },
        ]);
      } catch (err) {
        console.warn(`[FrameGate] Could not attach the serial log: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await saveIssueRun(run.issueKey, blocked);
    if (run.mode === 'gcp') {
      await deleteRunVmBestEffort(run.vmInstanceName, run.vmZone);
      try {
        await postBenchmarkCommentToJira(run.issueKey, blocked);
      } catch (err) {
        console.warn(`[FrameGate] Could not comment the stale run: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    result.push(blocked);
  }
  return result;
}

/** Marks a queued run as failed so the gate blocks with the real reason. */
async function failQueuedRun(issueKey: string, runId: string, message: string): Promise<void> {
  const existing = (await getIssueRuns(issueKey)).find((r) => r.runId === runId);
  if (!existing) return;
  await saveIssueRun(issueKey, {
    ...existing,
    status: 'BLOCK',
    phase: undefined,
    error: message,
    summary: `BLOCKED — ${existing.buildId} could not be verified: ${message}`,
    vmTerminated: true,
    completedAt: new Date().toISOString(),
  });
}

/**
 * Queue consumer: plans the run on the managed agent, then dispatches the GPU VM
 * (or produces a simulated Evaluation Sandbox result).
 */
export async function planAndDispatchFn(event: AsyncEvent<QueuedRun>) {
  const job = event.body;
  const { issueKey, runId } = job;
  try {
    const [{ sla, sceneName }, config, saSecret, projectRepoToken, anthropicApiKey, existingRuns] =
      await Promise.all([
        resolveIssuePerformanceSla(issueKey),
        getGpuConfig(),
        getGcpServiceAccountSecret(),
        getProjectRepoToken(),
        getAnthropicApiKey(),
        getIssueRuns(issueKey),
      ]);
    const pending = existingRuns.find((r) => r.runId === runId);
    if (!pending || pending.status !== 'RUNNING') {
      return; // cleared or force-stopped while queued
    }

    const plan = await synthesizeGpuExecutionPlan(
      {
        intent: job.intent,
        issueKey,
        buildId: job.buildId,
        sceneName,
        sla,
        config,
        originSurface: job.originSurface,
        projectRepoToken,
      },
      { apiKey: anthropicApiKey, registry: plannerRegistry }
    );

    const maxPerRun = config.maxCostPerRunUsd ?? 0.35;
    if ((plan.estimatedCostUsd ?? 0) > maxPerRun) {
      throw new Error(
        `Estimated run cost ($${(plan.estimatedCostUsd ?? 0).toFixed(3)}) exceeds per-run FinOps ceiling ($${maxPerRun.toFixed(2)}).`
      );
    }
    const resolvedBuildId = plan.packaging.sourceRef;

    if (config.mode === 'gcp') {
      if (!saSecret || !config.gcpProjectId) {
        throw new Error('GCP Project ID or Service Account JSON key is missing.');
      }
      const [callbackUrl, callbackSecret] = await Promise.all([
        webTrigger.getUrl('gpu-telemetry-callback'),
        getOrCreateCallbackSecret(),
      ]);
      const { instanceName, zone, triedZones } = await dispatchGcpSpotGpuRun({
        config,
        serviceAccountRaw: saSecret,
        runId,
        issueKey,
        buildId: resolvedBuildId,
        sceneName,
        callbackUrl,
        callbackSecret,
        plan,
        projectRepoToken,
      });
      await saveIssueRun(issueKey, {
        ...pending,
        buildId: resolvedBuildId,
        plan,
        phase: 'executing',
        estimatedCostUsd: plan.estimatedCostUsd ?? 0,
        gpuModel: `${isCpuTier(config) ? 'CPU · software Vulkan' : config.gpuType.toUpperCase()} (${zone} · Spot, pending)`,
        summary: `Provisioned ephemeral Spot instance ${instanceName} in ${zone}${triedZones.length > 1 ? ` (no Spot capacity in ${triedZones.slice(0, -1).join(', ')})` : ''} (hard TTL ${plan.ttlSeconds ?? config.defaultTtlMinutes * 60}s). Source: ${config.projectRepoUrl ? `${config.projectRepoUrl} @ ${resolvedBuildId}` : 'bundled sample project (no project repository configured)'}. Collecting [${plan.requestedArtifacts.join(', ')}]...`,
        vmInstanceName: instanceName,
        vmZone: zone,
        vmTerminated: false,
      });
      return;
    }

    // Evaluation Sandbox: the plan is real (managed agent), the results are simulated and
    // labelled as such. No GPU is used and nothing is charged.
    const sandboxRun = createSandboxBenchmarkRun({
      issueKey,
      buildId: resolvedBuildId,
      sceneName,
      sla,
      intent: plan.intent,
      plan,
    });
    sandboxRun.runId = runId;
    sandboxRun.estimatedCostUsd = 0;
    sandboxRun.createdAt = pending.createdAt;
    if (sandboxRun.artifacts && sandboxRun.artifacts.length > 0) {
      sandboxRun.artifacts = await uploadArtifactsToJiraIssue(issueKey, sandboxRun.artifacts);
    }
    await saveIssueRun(issueKey, sandboxRun);
    if (job.postComment) {
      await postBenchmarkCommentToJira(issueKey, sandboxRun);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[FrameGate] Run ${runId} on ${issueKey} failed before execution: ${message}`);
    await failQueuedRun(issueKey, runId, message.slice(0, 600));
  }
}

resolver.define('getIssueDashboard', async ({ payload, context }) => {
  const issueKey = (
    (payload as { issueKey?: string })?.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    'ENG-142'
  )
    .trim()
    .toUpperCase();

  const [{ sla, sceneName, issueSummary }, config, sprintSpendUsd, storedRuns] = await Promise.all([
    resolveIssuePerformanceSla(issueKey),
    getGpuConfig(),
    getSprintSpendUsd(),
    getIssueRuns(issueKey),
  ]);
  const runs = await reapStaleRuns(storedRuns, config);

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

/**
 * Returns the real baseline / candidate / diff renders (and clip) of a run as data: URLs.
 * Only attachments recorded on that run can be read.
 */
resolver.define('getRunEvidence', async ({ payload, context }) => {
  const p = (payload || {}) as { issueKey?: string; runId?: string };
  const issueKey = (
    p.issueKey ||
    (context as { extension?: { issue?: { key?: string } } })?.extension?.issue?.key ||
    ''
  )
    .trim()
    .toUpperCase();
  const run = (await getIssueRuns(issueKey)).find((r) => r.runId === p.runId);
  const evidence: Record<string, string> = {};
  if (!run) return { evidence };
  await Promise.all(
    (run.artifacts || [])
      .filter(
        (a) =>
          a.jiraAttachmentId &&
          a.role &&
          (a.kind === 'screenshots' || a.kind === 'video') &&
          /^(image\/(png|jpeg)|video\/mp4)$/.test(a.mimeType)
      )
      .map(async (a) => {
        const key = a.kind === 'video' ? 'video' : (a.role as string);
        const url = await readAttachmentAsDataUrl(
          a.jiraAttachmentId as string,
          a.mimeType,
          a.kind === 'video' ? 3_000_000 : 1_500_000
        );
        if (url) evidence[key] = url;
      })
  );
  return { evidence };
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
      zone: target.vmZone,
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
  const [config, sprintSpendUsd, callbackSecret, storedFleet, projectSpend] = await Promise.all([
    getGpuConfig(),
    getSprintSpendUsd(),
    getOrCreateCallbackSecret(),
    getRecentFleetRuns(),
    getProjectSpendBreakdown(),
  ]);
  const recentFleetRuns = await reapStaleRuns(storedFleet, config);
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
  const { config, serviceAccountJson, projectRepoToken, anthropicApiKey } = (payload || {}) as {
    config: Partial<GpuConfig>;
    serviceAccountJson?: string;
    projectRepoToken?: string;
    anthropicApiKey?: string;
  };
  const [saved, callbackSecret] = await Promise.all([
    saveGpuConfig(config, serviceAccountJson, projectRepoToken, anthropicApiKey),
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

resolver.define('verifyPlannerKey', async ({ payload }) => {
  const p = (payload || {}) as { anthropicApiKey?: string; plannerModel?: string };
  const [storedConfig, storedKey] = await Promise.all([getGpuConfig(), getAnthropicApiKey()]);
  const candidateKey =
    p.anthropicApiKey && p.anthropicApiKey.trim().length > 0 ? p.anthropicApiKey.trim() : storedKey;
  return verifyAnthropicPlannerKey(candidateKey, p.plannerModel || storedConfig.plannerModel);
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
    if (gpuType === 'cpu-software') {
      return {
        ok: true,
        mode: 'byoc',
        message: `Verified IAM & Compute Engine access on project "${projectId}" (${zone}) for the CPU tier (software Vulkan, no GPU quota needed) with hypervisor TTL auto-delete.`,
      };
    }
    const quota = await checkGpuQuota({ token, projectId, zone, gpuType });
    if (!quota.ok) {
      return { ok: false, mode: 'byoc', message: quota.message };
    }
    return {
      ok: true,
      mode: 'byoc',
      message: `Verified IAM & Compute Engine access on project "${projectId}" (${zone}) for Spot ${gpuType.toUpperCase()} with hypervisor TTL auto-delete. ${quota.message}`,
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
      `Run Cloud GPU verification for ${issueKey}${payload?.buildId ? ` on ${payload.buildId}` : ''} and evaluate SLA compliance`,
    originSurface: 'rovo',
    postComment: true,
  });
  // Planning and execution are asynchronous; the verdict is read with get-gpu-report-action.
  return {
    issueKey,
    runId: result.run.runId,
    status: result.run.status,
    phase: result.run.phase,
    summary:
      'Run accepted. A Claude managed agent is planning it, then it executes on the GPU. Call get-gpu-report-action for this issue in a few minutes to read the verdict and evidence.',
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
