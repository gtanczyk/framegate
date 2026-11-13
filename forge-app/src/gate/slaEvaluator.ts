import { GpuExecutionPlan, PerformanceSla, VerdictStatus } from '../types';

export interface RawTelemetryMetrics {
  avgFps: number;
  onePercentLowFps: number;
  peakVramGb: number;
  shaderErrors: number;
  p99LatencyMs?: number;
  /** Share of pixels (in %) differing from the baseline render, when a baseline was rendered. */
  visualDiffPct?: number;
  /** Runner-reported execution failure. Always blocks. */
  error?: string;
  /** Vulkan adapter was a CPU rasteriser: frame rates say nothing about the GPU. */
  softwareRendering?: boolean;
}

/**
 * Turns measured telemetry into a SHIP / BLOCK verdict against the effective SLA.
 * Pure function: used for runner callbacks and for Evaluation Sandbox runs alike.
 */
export function evaluateRunAgainstSla(
  metrics: RawTelemetryMetrics,
  sla: PerformanceSla,
  buildId: string,
  sceneName: string,
  plan?: GpuExecutionPlan
): { status: VerdictStatus; summary: string } {
  if (metrics.error) {
    return {
      status: 'BLOCK',
      summary: `BLOCKED — ${buildId} could not be verified: ${metrics.error}`,
    };
  }

  const violations: string[] = [];

  if (plan?.workloadKind === 'cuda-compute' || plan?.workloadKind === 'custom-gpu-script') {
    const maxP99 = sla.maxP99LatencyMs ?? 45.0;
    const hasP99 = typeof metrics.p99LatencyMs === 'number';
    if (hasP99 && (metrics.p99LatencyMs as number) > maxP99) {
      violations.push(`p99 latency ${(metrics.p99LatencyMs as number).toFixed(1)} ms > ${maxP99.toFixed(1)} ms SLA`);
    }
    if (metrics.peakVramGb > sla.maxVramGb) {
      violations.push(`peak VRAM ${metrics.peakVramGb.toFixed(1)} GB > ${sla.maxVramGb.toFixed(1)} GB ceiling`);
    }
    if (metrics.shaderErrors > 0) {
      violations.push(`workload exited with an error (${metrics.shaderErrors})`);
    }
    if (violations.length > 0) {
      return {
        status: 'BLOCK',
        summary: `BLOCKED — GPU compute workload (${buildId}) failed SLA checks: ${violations.join('; ')}.`,
      };
    }
    const p99Text = hasP99
      ? `p99 ${(metrics.p99LatencyMs as number).toFixed(1)} ms <= ${maxP99.toFixed(1)} ms, `
      : 'workload reported no p99 latency, ';
    return {
      status: 'SHIP',
      summary: `SHIP — GPU compute workload (${buildId}) passed: ${p99Text}VRAM ${metrics.peakVramGb.toFixed(1)} GB <= ${sla.maxVramGb.toFixed(1)} GB, exit code 0.`,
    };
  }

  if (metrics.softwareRendering) {
    violations.push('rendered on a software Vulkan adapter, not on the GPU');
  }
  if (metrics.avgFps < sla.minAvgFps) {
    violations.push(`avg frame rate ${metrics.avgFps.toFixed(1)} FPS < ${sla.minAvgFps} FPS threshold`);
  }
  if (metrics.onePercentLowFps < sla.minOnePercentLowFps) {
    violations.push(`1% low ${metrics.onePercentLowFps.toFixed(1)} FPS < ${sla.minOnePercentLowFps} FPS threshold`);
  }
  if (metrics.peakVramGb > sla.maxVramGb) {
    violations.push(`peak GPU memory ${metrics.peakVramGb.toFixed(1)} GB > ${sla.maxVramGb.toFixed(1)} GB ceiling`);
  }
  if (metrics.shaderErrors > 0) {
    violations.push(`${metrics.shaderErrors} shader / Vulkan error(s) in the engine log`);
  }
  if (
    typeof sla.maxVisualDiffPct === 'number' &&
    typeof metrics.visualDiffPct === 'number' &&
    metrics.visualDiffPct > sla.maxVisualDiffPct
  ) {
    violations.push(
      `render differs from baseline on ${metrics.visualDiffPct.toFixed(2)}% of pixels > ${sla.maxVisualDiffPct}% allowed`
    );
  }

  if (violations.length > 0) {
    return {
      status: 'BLOCK',
      summary: `BLOCKED — ${buildId} on "${sceneName}" violated ${sla.sourceTitle}: ${violations.join('; ')}.`,
    };
  }

  const diffText =
    typeof metrics.visualDiffPct === 'number'
      ? `, render diff ${metrics.visualDiffPct.toFixed(2)}% vs baseline`
      : '';
  return {
    status: 'SHIP',
    summary: `SHIP — ${buildId} on "${sceneName}" passed ${sla.sourceTitle}: avg ${metrics.avgFps.toFixed(1)} FPS, 1% low ${metrics.onePercentLowFps.toFixed(1)} FPS, peak VRAM ${metrics.peakVramGb.toFixed(1)} GB, no shader errors${diffText}.`,
  };
}
