import { kvs } from '@forge/kvs';
import { randomBytes } from 'node:crypto';
import { GpuBenchmarkRun, GpuConfig, ProjectSpendSummary } from '../types';

const CONFIG_KEY = 'framegate:config:v2';
const SPEND_KEY = 'framegate:sprint-spend-usd:v2';
const PROJECT_SPEND_KEY = 'framegate:project-spend:v2';
const FLEET_RECENT_KEY = 'framegate:fleet-recent:v2';
const GCP_SA_SECRET_KEY = 'framegate:gcp-service-account-json';
const CALLBACK_SECRET_KEY = 'framegate:callback-hmac-secret';
const PROJECT_REPO_TOKEN_KEY = 'framegate:project-repo-token';
const ANTHROPIC_API_SECRET_KEY = 'framegate:anthropic-api-key';

/** GPU VM boot image with NVIDIA driver, Docker and nvidia-container-toolkit preinstalled. */
export const DEFAULT_VM_SOURCE_IMAGE =
  'projects/deeplearning-platform-release/global/images/family/common-cu129-ubuntu-2204-nvidia-580';

export const DEFAULT_GPU_CONFIG: GpuConfig = {
  mode: 'sandbox',
  billingMode: 'sandbox',
  gcpProjectId: '',
  gcpZone: 'us-central1-a',
  gpuType: 'nvidia-l4',
  machineType: 'g2-standard-4',
  runnerImage: 'ghcr.io/gtanczyk/codegeist2026-gpu-runner:latest',
  projectRepoUrl: '',
  projectSubdir: '',
  vmSourceImage: DEFAULT_VM_SOURCE_IMAGE,
  gcsBucket: '',
  sprintBudgetUsd: 150,
  maxCostPerRunUsd: 0.35,
  maxConcurrentVms: 4,
  hardCapStop: true,
  requireApprovalForA100: true,
  artifactRetentionDays: 14,
  defaultTtlMinutes: 10,
  plannerModel: 'claude-opus-5-5',
};

export async function getGpuConfig(): Promise<GpuConfig> {
  const stored = (await kvs.get<Partial<GpuConfig>>(CONFIG_KEY)) || {};
  const [saSecret, repoToken, anthropicKey] = await Promise.all([
    kvs.getSecret<string>(GCP_SA_SECRET_KEY),
    kvs.getSecret<string>(PROJECT_REPO_TOKEN_KEY),
    kvs.getSecret<string>(ANTHROPIC_API_SECRET_KEY),
  ]);
  const merged: GpuConfig = {
    ...DEFAULT_GPU_CONFIG,
    ...stored,
    hasServiceAccountSecret: Boolean(saSecret && saSecret.trim().length > 10),
    hasProjectRepoToken: Boolean(repoToken && repoToken.trim().length > 0),
    hasAnthropicApiKey: Boolean(
      (anthropicKey && anthropicKey.trim().length > 0) || process.env.ANTHROPIC_API_KEY?.trim()
    ),
  };
  if (!merged.billingMode) {
    merged.billingMode = merged.mode === 'gcp' ? 'byoc' : 'sandbox';
  }
  return merged;
}

export async function saveGpuConfig(
  partial: Partial<GpuConfig>,
  serviceAccountJson?: string,
  projectRepoToken?: string,
  anthropicApiKey?: string
): Promise<GpuConfig> {
  const current = await getGpuConfig();
  const nextMode =
    partial.billingMode === 'byoc'
      ? 'gcp'
      : partial.billingMode === 'sandbox'
        ? 'sandbox'
        : partial.mode || current.mode;

  const next: GpuConfig = {
    ...current,
    ...partial,
    mode: nextMode,
    billingMode: partial.billingMode || (nextMode === 'gcp' ? 'byoc' : 'sandbox'),
  };
  delete next.hasServiceAccountSecret;
  delete next.hasProjectRepoToken;
  delete next.hasAnthropicApiKey;
  delete next.webtriggerUrl;
  delete next.callbackSecret;

  await kvs.set(CONFIG_KEY, next);
  if (serviceAccountJson && serviceAccountJson.trim().length > 0) {
    await kvs.setSecret(GCP_SA_SECRET_KEY, serviceAccountJson.trim());
  }
  if (typeof projectRepoToken === 'string' && projectRepoToken.trim().length > 0) {
    await kvs.setSecret(PROJECT_REPO_TOKEN_KEY, projectRepoToken.trim());
  }
  if (typeof anthropicApiKey === 'string' && anthropicApiKey.trim().length > 0) {
    await kvs.setSecret(ANTHROPIC_API_SECRET_KEY, anthropicApiKey.trim());
  }
  return getGpuConfig();
}

export async function getProjectRepoToken(): Promise<string | undefined> {
  return kvs.getSecret<string>(PROJECT_REPO_TOKEN_KEY);
}

/**
 * Reads the customer's encrypted Anthropic API key set by the Jira admin in
 * FrameGate Compute & FinOps (falls back to process.env only for local CLI tests).
 */
export async function getAnthropicApiKey(): Promise<string | undefined> {
  const stored = await kvs.getSecret<string>(ANTHROPIC_API_SECRET_KEY);
  if (stored && stored.trim().length > 0) {
    return stored.trim();
  }
  const envFallback = process.env.ANTHROPIC_API_KEY?.trim();
  return envFallback || undefined;
}

const PLANNER_AGENT_KEY = 'framegate:planner-agent:v1';

/** Managed Agents ids of the intent planner, provisioned once per installation. */
export const plannerRegistry = {
  async get() {
    return kvs.get<{ agentId: string; environmentId: string; definitionHash: string }>(PLANNER_AGENT_KEY);
  },
  async set(value: { agentId: string; environmentId: string; definitionHash: string }) {
    await kvs.set(PLANNER_AGENT_KEY, value);
  },
};

export async function getGcpServiceAccountSecret(): Promise<string | undefined> {
  return kvs.getSecret<string>(GCP_SA_SECRET_KEY);
}

export async function getOrCreateCallbackSecret(): Promise<string> {
  const existing = await kvs.getSecret<string>(CALLBACK_SECRET_KEY);
  if (existing && existing.length >= 32) {
    return existing;
  }
  const generated = randomBytes(24).toString('hex');
  await kvs.setSecret(CALLBACK_SECRET_KEY, generated);
  return generated;
}

function runsKey(issueKey: string): string {
  return `framegate:runs:v2:${issueKey.toUpperCase()}`;
}

export async function getIssueRuns(issueKey: string): Promise<GpuBenchmarkRun[]> {
  const list = await kvs.get<GpuBenchmarkRun[]>(runsKey(issueKey));
  return Array.isArray(list) ? list : [];
}

export async function clearIssueRuns(issueKey: string): Promise<void> {
  await kvs.set(runsKey(issueKey), []);
}

export async function saveIssueRun(issueKey: string, run: GpuBenchmarkRun): Promise<GpuBenchmarkRun[]> {
  const normalizedKey = issueKey.toUpperCase();
  const projectKey = normalizedKey.split('-')[0] || 'ENG';
  const enriched: GpuBenchmarkRun = {
    ...run,
    issueKey: normalizedKey,
    projectKey,
  };

  const existing = await getIssueRuns(normalizedKey);
  const filtered = existing.filter((r) => r.runId !== enriched.runId);
  const updated = [enriched, ...filtered].slice(0, 15);
  await kvs.set(runsKey(normalizedKey), updated);

  // Also maintain workspace-wide recent ephemeral VM fleet table (up to 12 runs)
  const fleet = (await kvs.get<GpuBenchmarkRun[]>(FLEET_RECENT_KEY)) || [];
  const nextFleet = [enriched, ...fleet.filter((f) => f.runId !== enriched.runId)].slice(0, 12);
  await kvs.set(FLEET_RECENT_KEY, nextFleet);

  return updated;
}

export async function getRecentFleetRuns(): Promise<GpuBenchmarkRun[]> {
  const fleet = await kvs.get<GpuBenchmarkRun[]>(FLEET_RECENT_KEY);
  return Array.isArray(fleet) ? fleet : [];
}

export async function getSprintSpendUsd(): Promise<number> {
  const val = await kvs.get<number>(SPEND_KEY);
  return typeof val === 'number' ? Number(val.toFixed(4)) : 0;
}

export async function getProjectSpendBreakdown(): Promise<ProjectSpendSummary[]> {
  const map = (await kvs.get<Record<string, ProjectSpendSummary>>(PROJECT_SPEND_KEY)) || {};
  return Object.values(map).sort((a, b) => b.spendUsd - a.spendUsd);
}

export async function addSprintSpendUsd(deltaUsd: number, issueKey?: string): Promise<number> {
  const cleanDelta = Math.max(0, deltaUsd);
  const current = await getSprintSpendUsd();
  const next = Number((current + cleanDelta).toFixed(4));
  await kvs.set(SPEND_KEY, next);

  if (issueKey) {
    const projectKey = issueKey.toUpperCase().split('-')[0] || 'ENG';
    const map = (await kvs.get<Record<string, ProjectSpendSummary>>(PROJECT_SPEND_KEY)) || {};
    const prev = map[projectKey] || { projectKey, runs: 0, spendUsd: 0 };
    map[projectKey] = {
      projectKey,
      runs: prev.runs + 1,
      spendUsd: Number((prev.spendUsd + cleanDelta).toFixed(4)),
    };
    await kvs.set(PROJECT_SPEND_KEY, map);
  }

  return next;
}

export async function resetWorkspaceBillingCycle(): Promise<void> {
  await Promise.all([kvs.set(SPEND_KEY, 0), kvs.set(PROJECT_SPEND_KEY, {})]);
}
