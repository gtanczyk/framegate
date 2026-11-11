import { GpuBenchmarkRun, PerformanceSla, VerdictStatus } from '../types';

export interface RawTelemetryMetrics {
  avgFps: number;
  onePercentLowFps: number;
  peakVramGb: number;
  shaderErrors: number;
}

export function evaluateRunAgainstSla(
  metrics: RawTelemetryMetrics,
  sla: PerformanceSla,
  buildId: string,
  sceneName: string
): { status: VerdictStatus; summary: string } {
  const violations: string[] = [];

  if (metrics.avgFps < sla.minAvgFps) {
    violations.push(`średnie FPS ${metrics.avgFps.toFixed(1)} < próg ${sla.minAvgFps} FPS`);
  }
  if (metrics.onePercentLowFps < sla.minOnePercentLowFps) {
    violations.push(`1% low ${metrics.onePercentLowFps.toFixed(1)} FPS < próg ${sla.minOnePercentLowFps} FPS`);
  }
  if (metrics.peakVramGb > sla.maxVramGb) {
    violations.push(`szczytowe VRAM ${metrics.peakVramGb.toFixed(1)} GB > limit ${sla.maxVramGb.toFixed(1)} GB`);
  }
  if (metrics.shaderErrors > 0) {
    violations.push(`wykryto błędy kompilacji/renderowania shaderów Vulkan (${metrics.shaderErrors})`);
  }

  if (violations.length > 0) {
    return {
      status: 'BLOCK',
      summary: `BLOCK RELEASE — Build ${buildId} na scenie "${sceneName}" narusza wymagania (${sla.sourceTitle}): ${violations.join('; ')}.`,
    };
  }

  return {
    status: 'SHIP',
    summary: `SHIP WITH CONFIDENCE — Build ${buildId} na scenie "${sceneName}" spełnia wszystkie progi (${sla.sourceTitle}): średnie ${metrics.avgFps.toFixed(1)} FPS, 1% low ${metrics.onePercentLowFps.toFixed(1)} FPS, VRAM ${metrics.peakVramGb.toFixed(1)} GB, zero błędów shaderów. Instancja GPU została wyłączona.`,
  };
}

export function createSandboxBenchmarkRun(params: {
  issueKey: string;
  buildId: string;
  sceneName: string;
  sla: PerformanceSla;
}): GpuBenchmarkRun {
  const { issueKey, buildId, sceneName, sla } = params;
  const now = new Date().toISOString();
  const isRegressionBuild = buildId.includes('141') || /broken|bug|fail|regres/i.test(buildId);

  const metrics: RawTelemetryMetrics = isRegressionBuild
    ? {
        avgFps: 28.4,
        onePercentLowFps: 16.2,
        peakVramGb: 6.8,
        shaderErrors: 1,
      }
    : {
        avgFps: 78.4,
        onePercentLowFps: 62.1,
        peakVramGb: 4.1,
        shaderErrors: 0,
      };

  const fpsSeries = isRegressionBuild
    ? [58, 54, 46, 35, 29, 26, 24, 27, 22, 19, 25, 28, 24, 21]
    : [76, 79, 81, 77, 75, 78, 80, 74, 76, 79, 82, 78, 77, 80];

  const { status, summary } = evaluateRunAgainstSla(metrics, sla, buildId, sceneName);

  return {
    runId: `run-${Date.now().toString(36)}`,
    issueKey,
    buildId,
    sceneName,
    mode: 'sandbox',
    gpuModel: 'NVIDIA L4 (24 GB • Demo Sandbox)',
    status,
    avgFps: metrics.avgFps,
    onePercentLowFps: metrics.onePercentLowFps,
    peakVramGb: metrics.peakVramGb,
    shaderErrors: metrics.shaderErrors,
    durationSec: 42,
    estimatedCostUsd: 0.008,
    fpsSeries,
    summary,
    vmInstanceName: `framegate-sandbox-${buildId.replace(/[^a-z0-9]/gi, '').toLowerCase()}`,
    vmTerminated: true,
    createdAt: now,
    completedAt: now,
  };
}
