import { fetchGcpSerialTail } from '../gcp/computeClient';
import { GpuBenchmarkRun, GpuConfig } from '../types';

/** Minimum seconds between two serial console reads for one run. */
export const SERIAL_REFRESH_SECONDS = 45;

export function serialRefreshDue(run: GpuBenchmarkRun, nowMs: number = Date.now()): boolean {
  if (run.mode !== 'gcp' || run.status !== 'RUNNING' || !run.vmInstanceName) return false;
  const last = Date.parse(run.serialFetchedAt || '');
  return !Number.isFinite(last) || nowMs - last >= SERIAL_REFRESH_SECONDS * 1000;
}

/**
 * Reads the VM serial tail for a RUNNING run. Best effort: the run is returned unchanged when the
 * VM is gone or the read fails, so the last good tail is kept for the stale-run report.
 */
export async function refreshSerialTail(
  run: GpuBenchmarkRun,
  config: GpuConfig,
  serviceAccountRaw: string | undefined
): Promise<GpuBenchmarkRun> {
  if (!serviceAccountRaw || !config.gcpProjectId || !run.vmInstanceName) return run;
  try {
    const tail = await fetchGcpSerialTail({
      config,
      serviceAccountRaw,
      instanceName: run.vmInstanceName,
      zone: run.vmZone,
    });
    if (tail === undefined) return run;
    return { ...run, serialTail: tail, serialFetchedAt: new Date().toISOString() };
  } catch (err) {
    console.warn(`[FrameGate] Serial read for ${run.vmInstanceName} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { ...run, serialFetchedAt: new Date().toISOString() };
  }
}

/** Last lines of the serial tail, for a one-line error. */
export function serialExcerpt(tail: string | undefined, maxChars = 700): string {
  if (!tail) return '';
  const lines = tail.trim().split('\n').slice(-12).join(' | ');
  return lines.slice(-maxChars);
}
