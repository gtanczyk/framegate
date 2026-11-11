import { kvs } from '@forge/kvs';
import { randomBytes } from 'node:crypto';
import { GpuBenchmarkRun, GpuConfig } from '../types';

const CONFIG_KEY = 'framegate:config:v1';
const SPEND_KEY = 'framegate:sprint-spend-usd:v1';
const GCP_SA_SECRET_KEY = 'framegate:gcp-service-account-json';
const CALLBACK_SECRET_KEY = 'framegate:callback-hmac-secret';

export const DEFAULT_GPU_CONFIG: GpuConfig = {
  mode: 'sandbox',
  gcpProjectId: '',
  gcpZone: 'europe-west4-a',
  gpuType: 'nvidia-l4',
  machineType: 'g2-standard-4',
  runnerImage: 'ghcr.io/gtanczyk/codegeist2026-gpu-runner:latest',
  sprintBudgetUsd: 50,
  defaultTtlMinutes: 15,
};

export async function getGpuConfig(): Promise<GpuConfig> {
  const stored = (await kvs.get<Partial<GpuConfig>>(CONFIG_KEY)) || {};
  const saSecret = await kvs.getSecret<string>(GCP_SA_SECRET_KEY);
  return {
    ...DEFAULT_GPU_CONFIG,
    ...stored,
    hasServiceAccountSecret: Boolean(saSecret && saSecret.trim().length > 10),
  };
}

export async function saveGpuConfig(
  partial: Partial<GpuConfig>,
  serviceAccountJson?: string
): Promise<GpuConfig> {
  const current = await getGpuConfig();
  const next: GpuConfig = {
    ...current,
    ...partial,
  };
  delete next.hasServiceAccountSecret;
  delete next.webtriggerUrl;
  delete next.callbackSecret;

  await kvs.set(CONFIG_KEY, next);
  if (serviceAccountJson && serviceAccountJson.trim().length > 0) {
    await kvs.setSecret(GCP_SA_SECRET_KEY, serviceAccountJson.trim());
  }
  return getGpuConfig();
}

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
  return `framegate:runs:${issueKey.toUpperCase()}`;
}

export async function getIssueRuns(issueKey: string): Promise<GpuBenchmarkRun[]> {
  const list = await kvs.get<GpuBenchmarkRun[]>(runsKey(issueKey));
  return Array.isArray(list) ? list : [];
}

export async function saveIssueRun(issueKey: string, run: GpuBenchmarkRun): Promise<GpuBenchmarkRun[]> {
  const existing = await getIssueRuns(issueKey);
  const filtered = existing.filter((r) => r.runId !== run.runId);
  const updated = [run, ...filtered].slice(0, 15);
  await kvs.set(runsKey(issueKey), updated);
  return updated;
}

export async function getSprintSpendUsd(): Promise<number> {
  const val = await kvs.get<number>(SPEND_KEY);
  return typeof val === 'number' ? Number(val.toFixed(4)) : 0;
}

export async function addSprintSpendUsd(deltaUsd: number): Promise<number> {
  const current = await getSprintSpendUsd();
  const next = Number((current + Math.max(0, deltaUsd)).toFixed(4));
  await kvs.set(SPEND_KEY, next);
  return next;
}
