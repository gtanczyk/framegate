import {
  GeneratedArtifact,
  GpuBenchmarkRun,
  GpuExecutionPlan,
  PerformanceSla,
  VerdictStatus,
} from '../types';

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
  sceneName: string,
  plan?: GpuExecutionPlan
): { status: VerdictStatus; summary: string } {
  const violations: string[] = [];

  if (plan?.workloadKind === 'cuda-compute') {
    if (metrics.peakVramGb > sla.maxVramGb) {
      violations.push(`szczytowe VRAM ${metrics.peakVramGb.toFixed(1)} GB > limit ${sla.maxVramGb.toFixed(1)} GB`);
    }
    if (metrics.shaderErrors > 0) {
      violations.push(`wykryto błąd wykonania kernela CUDA / przekroczenie p99 latency (${metrics.shaderErrors})`);
    }
    if (violations.length > 0) {
      return {
        status: 'BLOCK',
        summary: `BLOCK — Zadanie obliczeniowe GPU (${buildId}) nie spełniło kryteriów akceptacji: ${violations.join('; ')}.`,
      };
    }
    return {
      status: 'SHIP',
      summary: `SHIP WITH CONFIDENCE — Zadanie obliczeniowe CUDA (${buildId}) zakończone sukcesem: VRAM ${metrics.peakVramGb.toFixed(1)} GB <= ${sla.maxVramGb.toFixed(1)} GB, obliczenia zweryfikowane, artefakty gotowe.`,
    };
  }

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

export function buildArtifactsForPlan(params: {
  plan?: GpuExecutionPlan;
  metrics: RawTelemetryMetrics;
  buildId: string;
  sceneName: string;
  isRegression: boolean;
}): {
  artifacts: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
} {
  const { plan, metrics, buildId, sceneName, isRegression } = params;
  const requested = plan?.requestedArtifacts || ['screenshots', 'fps-telemetry', 'logs'];
  const artifacts: GeneratedArtifact[] = [];
  let computeResults: Record<string, string | number> | undefined;

  if (requested.includes('screenshots')) {
    artifacts.push({
      kind: 'screenshots',
      title: `Porównanie klatek Before / After (${buildId})`,
      description: isRegression
        ? `Wykryto różnicę wizualną 38.4% na scenie "${sceneName}" (brakujące odbicia wody / różowa siatka fallbacku shadera).`
        : `Zrzuty 1920x1080 PNG z kamery referencyjnej "${sceneName}" — zgodność wizualna 99.4% z wzorcem.`,
      mimeType: 'image/png',
      metrics: {
        resolution: '1920x1080',
        capturedFrames: 4,
        visualDiffPct: isRegression ? '38.4%' : '0.6%',
      },
    });
  }

  if (requested.includes('video')) {
    artifacts.push({
      kind: 'video',
      title: `Nagranie przelotu kamery GPU (${buildId} • 6.0s 1080p60)`,
      description: isRegression
        ? 'Klip WebM/NVENC zarejestrował zacięcia klatek (stutter 58 ms) w sektorze mgły wolumetrycznej.'
        : 'Płynny klip 6.0s WebM (NVENC) ze ścieżki kamery bez spadków poniżej 60 FPS.',
      mimeType: 'video/webm',
      metrics: {
        durationSec: 6.0,
        codec: 'VP9 / NVENC',
        avgBitrateMbps: 14.2,
        droppedFrames: isRegression ? 47 : 0,
      },
    });
  }

  if (requested.includes('compute-metrics') || plan?.workloadKind === 'cuda-compute') {
    computeResults = isRegression
      ? {
          throughput: '412 tok/s',
          p99LatencyMs: 64.8,
          fp16Tflops: 41.3,
          peakVramGb: metrics.peakVramGb,
          exitCode: 1,
        }
      : {
          throughput: '1,480 tok/s',
          p99LatencyMs: 16.4,
          fp16Tflops: 119.6,
          peakVramGb: metrics.peakVramGb,
          exitCode: 0,
        };
    artifacts.push({
      kind: 'compute-metrics',
      title: `Wyniki obliczeń CUDA / PyTorch (${buildId})`,
      description: isRegression
        ? 'Przekroczono budżet opóźnienia p99 (64.8 ms > 25.0 ms) oraz limit pamięci VRAM.'
        : 'Obliczenia FP16 na karcie NVIDIA L4 zakończone w limicie SLA (p99 16.4 ms, 1,480 tok/s).',
      mimeType: 'application/json',
      metrics: computeResults,
    });
  }

  if (requested.includes('fps-telemetry')) {
    artifacts.push({
      kind: 'fps-telemetry',
      title: 'Profil telemetrii GPU (600 klatek + nvidia-smi)',
      description: `Średnie ${metrics.avgFps.toFixed(1)} FPS, 1% Low ${metrics.onePercentLowFps.toFixed(1)} FPS, szczytowe VRAM ${metrics.peakVramGb.toFixed(1)} GB.`,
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
    title: 'Log wykonawczy Agenta VM (Vulkan / CUDA / stdout)',
    description:
      metrics.shaderErrors > 0
        ? 'ERROR: VK_ERROR_INVALID_SHADER_NV in res://shaders/swamp_water.gdshader:42'
        : 'Exit code 0 — brak błędów kompilacji shaderów i wyjątków runtime.',
    mimeType: 'text/plain',
    metrics: {
      errors: metrics.shaderErrors,
    },
  });

  return { artifacts, computeResults };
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
  const isRegressionBuild =
    buildId.includes('141') ||
    /broken|bug|fail|regres/i.test(buildId) ||
    /regres|popsut|broken|build-141/i.test(intent || '');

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

  const { status, summary } = evaluateRunAgainstSla(metrics, sla, buildId, sceneName, plan);
  const { artifacts, computeResults } = buildArtifactsForPlan({
    plan,
    metrics,
    buildId,
    sceneName,
    isRegression: isRegressionBuild,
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
    mode: 'sandbox',
    gpuModel: 'NVIDIA L4 (24 GB • Demo Sandbox)',
    status,
    avgFps: metrics.avgFps,
    onePercentLowFps: metrics.onePercentLowFps,
    peakVramGb: metrics.peakVramGb,
    shaderErrors: metrics.shaderErrors,
    durationSec: plan?.workloadKind === 'video-flythrough' ? 28 : 42,
    estimatedCostUsd: 0.008,
    fpsSeries,
    summary,
    vmInstanceName: `framegate-sandbox-${buildId.replace(/[^a-z0-9]/gi, '').toLowerCase()}`,
    vmTerminated: true,
    createdAt: now,
    completedAt: now,
  };
}
