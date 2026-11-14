import { GpuBenchmarkRun, GpuConfig } from '../types';

/** Extra time after the VM's hard TTL for the runner's callback to arrive. */
export const CALLBACK_GRACE_SECONDS = 180;
/** A run still planning after this long lost its queue event. */
export const MAX_PLANNING_SECONDS = 15 * 60;

/**
 * Decides whether a RUNNING run can no longer finish on its own and returns the
 * reason to block it with. A VM is deleted by the hypervisor at its TTL, so a run
 * without a callback after TTL + grace will never get one.
 */
export function staleRunReason(
  run: GpuBenchmarkRun,
  config: Pick<GpuConfig, 'defaultTtlMinutes'>,
  nowMs: number = Date.now()
): string | undefined {
  if (run.status !== 'RUNNING') return undefined;
  const startedMs = Date.parse(run.createdAt || '');
  if (!Number.isFinite(startedMs)) return undefined;
  const ageSec = (nowMs - startedMs) / 1000;

  if (run.phase === 'planning' || !run.vmInstanceName) {
    return ageSec > MAX_PLANNING_SECONDS
      ? `The run never left planning (no VM after ${Math.round(ageSec / 60)} min).`
      : undefined;
  }

  const ttlSec =
    run.plan?.ttlSeconds ?? Math.max(60, (Number(config.defaultTtlMinutes) || 10) * 60);
  if (ageSec > ttlSec + CALLBACK_GRACE_SECONDS) {
    return `No result from VM ${run.vmInstanceName} within its ${ttlSec}s hard TTL; the hypervisor has deleted it. Check the VM serial log in GCP for the cause.`;
  }
  return undefined;
}

/** Returns a copy of the run blocked with the given reason. */
export function blockStaleRun(run: GpuBenchmarkRun, reason: string): GpuBenchmarkRun {
  return {
    ...run,
    status: 'BLOCK',
    phase: undefined,
    error: reason,
    summary: `BLOCKED — ${run.buildId} could not be verified: ${reason}`,
    vmTerminated: true,
    completedAt: new Date().toISOString(),
  };
}
