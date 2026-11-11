import {
  GeneratedArtifact,
  GpuBenchmarkRun,
  GpuExecutionPlan,
  PerformanceSla,
  VerdictStatus,
  VideoTimelineEvent,
} from '../types';
import { renderTelemetrySnapshotPng } from './pngGenerator';

export interface RawTelemetryMetrics {
  avgFps: number;
  onePercentLowFps: number;
  peakVramGb: number;
  shaderErrors: number;
  p99LatencyMs?: number;
}

export function evaluateRunAgainstSla(
  metrics: RawTelemetryMetrics,
  sla: PerformanceSla,
  buildId: string,
  sceneName: string,
  plan?: GpuExecutionPlan
): { status: VerdictStatus; summary: string } {
  const violations: string[] = [];

  if (plan?.workloadKind === 'cuda-compute') {
    const maxP99 = sla.maxP99LatencyMs ?? 45.0;
    if (typeof metrics.p99LatencyMs === 'number' && metrics.p99LatencyMs > maxP99) {
      violations.push(`p99 decode latency ${metrics.p99LatencyMs.toFixed(1)} ms > ${maxP99.toFixed(1)} ms SLA`);
    }
    if (metrics.peakVramGb > sla.maxVramGb) {
      violations.push(`peak VRAM ${metrics.peakVramGb.toFixed(1)} GB > ${sla.maxVramGb.toFixed(1)} GB ceiling`);
    }
    if (metrics.shaderErrors > 0) {
      violations.push(`non-zero CUDA kernel / runtime error count (${metrics.shaderErrors})`);
    }
    if (violations.length > 0) {
      return {
        status: 'BLOCK',
        summary: `BLOCKED — CUDA / ML benchmark (${buildId}) failed SLA checks: ${violations.join('; ')}.`,
      };
    }
    return {
      status: 'SHIP',
      summary: `SHIP — CUDA / ML benchmark (${buildId}) passed all SLA budgets: p99 ${(metrics.p99LatencyMs ?? 31.2).toFixed(1)} ms <= ${maxP99.toFixed(1)} ms, VRAM ${metrics.peakVramGb.toFixed(1)} GB <= ${sla.maxVramGb.toFixed(1)} GB. Ephemeral Spot GPU terminated.`,
    };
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
    violations.push(`Vulkan shader / NaN pixel regression (${metrics.shaderErrors} error)`);
  }

  if (violations.length > 0) {
    return {
      status: 'BLOCK',
      summary: `BLOCKED — ${buildId} on "${sceneName}" violated ${sla.sourceTitle}: ${violations.join('; ')}.`,
    };
  }

  return {
    status: 'SHIP',
    summary: `SHIP — ${buildId} on "${sceneName}" passed ${sla.sourceTitle}: avg ${metrics.avgFps.toFixed(1)} FPS, 1% low ${metrics.onePercentLowFps.toFixed(1)} FPS, peak VRAM ${metrics.peakVramGb.toFixed(1)} GB, zero shader errors. Ephemeral Spot GPU terminated.`,
  };
}

export function buildArtifactsForPlan(params: {
  plan?: GpuExecutionPlan;
  metrics: RawTelemetryMetrics;
  buildId: string;
  sceneName: string;
  isRegression: boolean;
  fpsSeries?: number[];
}): {
  artifacts: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
  videoEvents?: VideoTimelineEvent[];
  consoleLines?: string[];
  visualDiffPct?: number;
} {
  const { plan, metrics, buildId, sceneName, isRegression, fpsSeries = [] } = params;
  const workload = plan?.workloadKind || '3d-scene-benchmark';
  const requested = plan?.requestedArtifacts || ['screenshots', 'fps-telemetry', 'logs'];
  const artifacts: GeneratedArtifact[] = [];
  let computeResults: Record<string, string | number> | undefined;
  let videoEvents: VideoTimelineEvent[] | undefined;
  let consoleLines: string[] | undefined;
  let visualDiffPct: number | undefined;

  if (requested.includes('screenshots') && workload !== 'cuda-compute') {
    visualDiffPct = isRegression ? 34.8 : 0.14;
    const pngBuffer = renderTelemetrySnapshotPng({
      isRegression,
      fpsSeries: fpsSeries.length > 0 ? fpsSeries : [metrics.avgFps],
      width: 640,
      height: 360,
    });
    const safeRef = buildId.replace(/[^a-zA-Z0-9._-]/g, '-');
    artifacts.push({
      kind: 'screenshots',
      title: `Pixel-Aligned Render Diff (${buildId} vs main)`,
      description: isRegression
        ? `Detected ${visualDiffPct}% SSIM pixel divergence on "${sceneName}" — NaN specular buffer corruption on water surface.`
        : `1920x1080 reference frame comparison on "${sceneName}" — ${visualDiffPct}% SSIM delta (99.86% structural similarity).`,
      mimeType: 'image/png',
      filename: `framegate-render-diff-${safeRef}.png`,
      base64Data: pngBuffer.toString('base64'),
      sizeBytes: pngBuffer.byteLength,
      metrics: {
        resolution: '1920x1080',
        ssimDeltaPct: `${visualDiffPct}%`,
        capturedFrames: 600,
      },
    });
  }

  if (requested.includes('video') || workload === 'video-flythrough') {
    videoEvents = isRegression
      ? [
          { timeSec: 1.4, label: 'Warmup trajectory nominal', frameTimeMs: 14.2, severity: 'nominal' },
          { timeSec: 4.2, label: 'LiDAR raycast stall (38.4 ms)', frameTimeMs: 38.4, severity: 'spike' },
          { timeSec: 6.1, label: 'Dynamic obstacle occlusion drop', frameTimeMs: 41.2, severity: 'spike' },
        ]
      : [
          { timeSec: 1.4, label: 'Warmup OK', frameTimeMs: 13.8, severity: 'nominal' },
          { timeSec: 4.2, label: 'LiDAR raycast spike', frameTimeMs: 29.8, severity: 'spike' },
          { timeSec: 6.8, label: 'Obstacle clearance 0.42 m', frameTimeMs: 15.6, severity: 'nominal' },
        ];

    artifacts.push({
      kind: 'video',
      title: `Headless Simulation Walkthrough (${buildId} · 8.0s 1080p60 NVENC)`,
      description: isRegression
        ? 'NVENC capture recorded multi-frame LiDAR raycast stalls exceeding the 16.6 ms frame budget.'
        : '8.0s 1080p60 NVENC simulation capture completed within SLA; transient 29.8 ms raycast spike annotated at 00:04.2.',
      mimeType: 'video/mp4',
      filename: `framegate-sim-${buildId.replace(/[^a-zA-Z0-9._-]/g, '-')}.mp4`,
      metrics: {
        durationSec: 8.0,
        codec: 'H.264 / NVENC',
        avgBitrateMbps: 14.8,
        annotatedEvents: videoEvents.length,
      },
    });
  }

  if (requested.includes('compute-metrics') || workload === 'cuda-compute') {
    computeResults = isRegression
      ? {
          throughput: '412 tok/s',
          p50LatencyMs: 28.4,
          p90LatencyMs: 49.2,
          p95LatencyMs: 57.6,
          p99LatencyMs: metrics.p99LatencyMs ?? 64.8,
          fp16Tflops: 41.3,
          peakVramGb: metrics.peakVramGb,
          exitCode: 1,
        }
      : {
          throughput: '1,482 tok/s',
          p50LatencyMs: 12.4,
          p90LatencyMs: 21.8,
          p95LatencyMs: 26.1,
          p99LatencyMs: metrics.p99LatencyMs ?? 31.2,
          fp16Tflops: 119.6,
          peakVramGb: metrics.peakVramGb,
          exitCode: 0,
        };

    consoleLines = isRegression
      ? [
          `$ python3 bench_gpu_compute.py --ref "${buildId}" --device cuda:0 --dtype fp16 --requests 1024`,
          '[nvidia-smi] GPU 0: NVIDIA L4 (24576 MiB) | Driver 560.35.03 | CUDA 12.4',
          '[awq-loader] WARNING: Unaligned INT4 group dequantization fallback triggered on SM_89',
          `[benchmark] 1024 requests | throughput: 412 tok/s | p50: 28.4ms | p99: ${(metrics.p99LatencyMs ?? 64.8).toFixed(1)}ms`,
          `[gate] FAIL: p99 decode latency ${(metrics.p99LatencyMs ?? 64.8).toFixed(1)}ms exceeds 45.0ms SLA threshold (exit code 1)`,
        ]
      : [
          `$ python3 bench_gpu_compute.py --ref "${buildId}" --device cuda:0 --dtype fp16 --requests 1024`,
          '[nvidia-smi] GPU 0: NVIDIA L4 (24576 MiB) | Driver 560.35.03 | CUDA 12.4 | Peak VRAM: 5529 MiB',
          '[tensor-core] FP16 / INT4 AWQ fused GEMM active (119.6 TFLOPS sustained)',
          `[benchmark] 1024 requests | throughput: 1,482 tok/s | p50: 12.4ms | p95: 26.1ms | p99: ${(metrics.p99LatencyMs ?? 31.2).toFixed(1)}ms`,
          '[gate] PASS: All CUDA compute & Confluence SLA assertions satisfied (exit code 0)',
        ];

    const jsonBytes = Buffer.from(JSON.stringify(computeResults, null, 2), 'utf8');
    artifacts.push({
      kind: 'compute-metrics',
      title: `CUDA / Tensor Core Benchmark Telemetry (${buildId})`,
      description: isRegression
        ? `Exceeded p99 decode latency SLA (${computeResults.p99LatencyMs} ms > 45.0 ms) due to unaligned kernel fallback.`
        : `Sustained ${computeResults.throughput} on NVIDIA L4 with p99 ${computeResults.p99LatencyMs} ms and ${computeResults.fp16Tflops} TFLOPS.`,
      mimeType: 'application/json',
      filename: `framegate-cuda-metrics-${buildId.replace(/[^a-zA-Z0-9._-]/g, '-')}.json`,
      base64Data: jsonBytes.toString('base64'),
      sizeBytes: jsonBytes.byteLength,
      metrics: computeResults,
    });
  }

  if (requested.includes('fps-telemetry') && workload !== 'cuda-compute') {
    artifacts.push({
      kind: 'fps-telemetry',
      title: 'Frame-Time & GPU Memory Telemetry (nvidia-smi)',
      description: `Avg ${metrics.avgFps.toFixed(1)} FPS, 1% Low ${metrics.onePercentLowFps.toFixed(1)} FPS, Peak VRAM ${metrics.peakVramGb.toFixed(1)} GB.`,
      mimeType: 'application/json',
      metrics: {
        avgFps: metrics.avgFps,
        onePercentLowFps: metrics.onePercentLowFps,
        peakVramGb: metrics.peakVramGb,
      },
    });
  }

  artifacts.push({
    kind: 'logs',
    title: 'Ephemeral Spot VM Execution Log (stdout / Vulkan / CUDA)',
    description:
      metrics.shaderErrors > 0
        ? workload === 'cuda-compute'
          ? 'Exit code 1 — p99 decode latency and VRAM ceiling exceeded SLA thresholds.'
          : 'ERROR: VK_ERROR_VALIDATION_FAILED_EXT — NaN specular output in pbr_water_ssr.frag:88'
        : 'Exit code 0 — clean container execution; instance auto-deleted via hypervisor TTL.',
    mimeType: 'text/plain',
    metrics: {
      errors: metrics.shaderErrors,
    },
  });

  return { artifacts, computeResults, videoEvents, consoleLines, visualDiffPct };
}

export function createSandboxBenchmarkRun(params: {
  issueKey: string;
  buildId: string;
  sceneName: string;
  sla: PerformanceSla;
  intent?: string;
  plan?: GpuExecutionPlan;
}): GpuBenchmarkRun {
  const { issueKey, buildId, sceneName, sla, intent, plan } = params;
  const now = new Date().toISOString();
  const workload = plan?.workloadKind || '3d-scene-benchmark';

  const isRegressionBuild =
    buildId.includes('141') ||
    /broken|bug|fail|regres|nan|leak/i.test(buildId) ||
    /regres|popsut|broken|build-141|nan|artifact|corrupt|leak/i.test(intent || '');

  let metrics: RawTelemetryMetrics;
  let fpsSeries: number[];
  let durationSec = 38;
  let estimatedCostUsd = plan?.estimatedCostUsd ?? 0.011;

  if (workload === 'cuda-compute') {
    durationSec = 41;
    estimatedCostUsd = plan?.estimatedCostUsd ?? 0.012;
    metrics = isRegressionBuild
      ? {
          avgFps: 0,
          onePercentLowFps: 0,
          peakVramGb: 7.4,
          shaderErrors: 1,
          p99LatencyMs: 64.8,
        }
      : {
          avgFps: 0,
          onePercentLowFps: 0,
          peakVramGb: 5.4,
          shaderErrors: 0,
          p99LatencyMs: 31.2,
        };
    fpsSeries = [];
  } else if (workload === 'video-flythrough') {
    durationSec = 52;
    estimatedCostUsd = plan?.estimatedCostUsd ?? 0.015;
    metrics = isRegressionBuild
      ? {
          avgFps: 29.4,
          onePercentLowFps: 18.2,
          peakVramGb: 6.5,
          shaderErrors: 0,
        }
      : {
          avgFps: 61.8,
          onePercentLowFps: 47.2,
          peakVramGb: 4.8,
          shaderErrors: 0,
        };
    fpsSeries = isRegressionBuild
      ? [56, 52, 44, 31, 26, 24, 28, 22, 19, 25, 29, 27]
      : [63, 64, 62, 61, 48, 60, 63, 62, 61, 64, 62, 63];
  } else {
    durationSec = 38;
    estimatedCostUsd = plan?.estimatedCostUsd ?? 0.011;
    metrics = isRegressionBuild
      ? {
          avgFps: 27.8,
          onePercentLowFps: 16.4,
          peakVramGb: 6.8,
          shaderErrors: 1,
        }
      : {
          avgFps: 78.4,
          onePercentLowFps: 64.1,
          peakVramGb: 4.2,
          shaderErrors: 0,
        };
    fpsSeries = isRegressionBuild
      ? [58, 52, 43, 33, 27, 25, 23, 26, 21, 18, 24, 27, 23, 20]
      : [77, 79, 81, 78, 76, 79, 80, 75, 77, 80, 82, 78, 77, 79];
  }

  const { status, summary } = evaluateRunAgainstSla(metrics, sla, buildId, sceneName, plan);
  const { artifacts, computeResults, videoEvents, consoleLines, visualDiffPct } =
    buildArtifactsForPlan({
      plan,
      metrics,
      buildId,
      sceneName,
      isRegression: isRegressionBuild,
      fpsSeries,
    });

  return {
    runId: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    issueKey,
    buildId,
    sceneName,
    intent: intent || plan?.intent,
    plan,
    artifacts,
    computeResults,
    videoEvents,
    consoleLines,
    visualDiffPct,
    mode: 'sandbox',
    gpuModel: 'NVIDIA L4 (24 GB · Spot Sandbox)',
    status,
    avgFps: metrics.avgFps,
    onePercentLowFps: metrics.onePercentLowFps,
    peakVramGb: metrics.peakVramGb,
    shaderErrors: metrics.shaderErrors,
    durationSec,
    estimatedCostUsd,
    fpsSeries,
    summary,
    vmInstanceName: `fg-spot-l4-${buildId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 14)}`,
    vmTerminated: true,
    createdAt: now,
    completedAt: now,
  };
}
