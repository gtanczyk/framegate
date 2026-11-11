import { invoke } from '@forge/bridge';

export type BillingMode = 'sandbox' | 'byoc' | 'managed';
export type WorkloadKind =
  | '3d-scene-benchmark'
  | 'video-flythrough'
  | 'cuda-compute'
  | 'custom-gpu-script';

export interface PerformanceSla {
  sourceTitle: string;
  sourceUrl?: string;
  targetGpu: string;
  resolution: string;
  minAvgFps: number;
  minOnePercentLowFps: number;
  maxVramGb: number;
  maxP99LatencyMs?: number;
}

export interface GpuExecutionPlan {
  intent: string;
  workloadKind: WorkloadKind;
  packaging: {
    sourceRef: string;
    detectedRuntime: string;
    containerImage: string;
    entrypointCommand: string;
  };
  requestedArtifacts: string[];
  calculations: string[];
  acceptanceCriteria: string[];
  deliveryTargets: string[];
  plannerEngine: 'vertex-gemini' | 'heuristic-agent';
  reasoningSteps: string[];
  estimatedCostUsd?: number;
  ttlSeconds?: number;
}

export interface VideoTimelineEvent {
  timeSec: number;
  label: string;
  frameTimeMs: number;
  severity: 'nominal' | 'spike';
}

export interface GeneratedArtifact {
  kind: 'screenshots' | 'video' | 'fps-telemetry' | 'compute-metrics' | 'logs';
  title: string;
  description: string;
  mimeType: string;
  filename?: string;
  jiraAttachmentId?: string;
  downloadUrl?: string;
  sizeBytes?: number;
  metrics?: Record<string, string | number>;
}

export interface GpuConfig {
  mode: 'sandbox' | 'gcp';
  billingMode?: BillingMode;
  gcpProjectId: string;
  gcpZone: string;
  gpuType: 'nvidia-l4' | 'nvidia-tesla-t4';
  machineType: 'g2-standard-4' | 'n1-standard-4';
  runnerImage: string;
  gcsBucket?: string;
  sprintBudgetUsd: number;
  maxCostPerRunUsd?: number;
  maxConcurrentVms?: number;
  hardCapStop?: boolean;
  requireApprovalForA100?: boolean;
  artifactRetentionDays?: number;
  defaultTtlMinutes: number;
  hasServiceAccountSecret?: boolean;
  webtriggerUrl?: string;
  callbackSecret?: string;
}

export interface ProjectSpendSummary {
  projectKey: string;
  runs: number;
  spendUsd: number;
}

export interface GpuBenchmarkRun {
  runId: string;
  issueKey: string;
  projectKey?: string;
  buildId: string;
  sceneName: string;
  intent?: string;
  plan?: GpuExecutionPlan;
  artifacts?: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
  videoEvents?: VideoTimelineEvent[];
  consoleLines?: string[];
  visualDiffPct?: number;
  mode: 'sandbox' | 'gcp';
  gpuModel: string;
  status: 'SHIP' | 'BLOCK' | 'RUNNING';
  avgFps: number;
  onePercentLowFps: number;
  peakVramGb: number;
  shaderErrors: number;
  durationSec: number;
  estimatedCostUsd: number;
  fpsSeries: number[];
  summary: string;
  vmInstanceName?: string;
  vmTerminated: boolean;
  createdAt: string;
}

export interface PinAnnotation {
  id: number;
  xPct: number;
  yPct: number;
  pxX: number;
  pxY: number;
  deltaLabel: string;
}

export interface ScenarioPreset {
  label: string;
  ref: string;
  estCost: string;
  intent: string;
}

export const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    label: 'Visual diff · Pass',
    ref: 'fix/water-ssr',
    estCost: '~$0.011',
    intent:
      'Compare branch fix/water-ssr against main on L4 GPU, generate pixel-aligned Before/After render diff, and verify 60 FPS SLA',
  },
  {
    label: 'Shader regression · Block',
    ref: 'build-141',
    estCost: '~$0.011',
    intent:
      'Verify candidate build-141 on harbor_dock_pbr, capture visual render diff for NaN water shader artifacts, and enforce SLA gate',
  },
  {
    label: 'Sim video (PL -> EN)',
    ref: 'sim/amr-lidar',
    estCost: '~$0.015',
    intent:
      'Odpal 8s symulacji LiDAR wózka AMR na gałęzi sim/amr-lidar, nagraj wideo 1080p60 NVENC i oznacz spadki frame-time',
  },
  {
    label: 'CUDA / vLLM latency',
    ref: 'feat/awq-kernel',
    estCost: '~$0.012',
    intent:
      'Benchmark vLLM Llama-3-8B AWQ on Spot L4 for feat/awq-kernel, compute token throughput, p50-p99 decode latency, and Tensor Core TFLOPS',
  },
];

export interface LiveIntentPreview {
  workloadKind: WorkloadKind;
  profileLabel: string;
  estCost: string;
  detectedLang: 'EN' | 'PL';
  viewLabel: string;
}

export function classifyLiveIntent(intent: string): LiveIntentPreview {
  const lower = intent.toLowerCase();
  const isPolish =
    /[ąćęłńóśźż]/i.test(intent) ||
    /\b(odpal|sprawdź|porównaj|nagraj|policz|gałęzi|symulacj|klatek|wideo)\b/i.test(lower);

  if (
    /\b(cuda|pytorch|torch|vllm|llama|awq|fp16|int4|tflops|latency|throughput|tok\/s|policz|oblicz)\b/i.test(
      lower
    )
  ) {
    return {
      workloadKind: 'cuda-compute',
      profileLabel: 'cuda-bench (PyTorch 2.5)',
      estCost: '$0.012',
      detectedLang: isPolish ? 'PL' : 'EN',
      viewLabel: 'CUDA Latency Profiler',
    };
  }

  if (
    /\b(video|walkthrough|flythrough|lidar|amr|isaac|robot|wideo|nagraj|film|symulacj)\b/i.test(
      lower
    )
  ) {
    return {
      workloadKind: 'video-flythrough',
      profileLabel: 'sim-walkthrough (NVENC)',
      estCost: '$0.015',
      detectedLang: isPolish ? 'PL' : 'EN',
      viewLabel: 'Sim Telemetry Scrubber',
    };
  }

  return {
    workloadKind: '3d-scene-benchmark',
    profileLabel: 'render-diff (Vulkan 1.3)',
    estCost: '$0.011',
    detectedLang: isPolish ? 'PL' : 'EN',
    viewLabel: 'Visual Render Inspector',
  };
}

export async function callBackend<T>(
  functionKey: string,
  payload?: Record<string, unknown>
): Promise<T> {
  const res = await invoke<T>(functionKey, payload);
  if (res && typeof res === 'object' && 'body' in res && 'metadata' in res) {
    return (res as { body: T }).body;
  }
  return res as T;
}

export async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback for sandboxed iframe
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch {
    return false;
  }
}
