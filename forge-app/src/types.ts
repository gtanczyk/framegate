export type ExecutionMode = 'sandbox' | 'gcp';

export type VerdictStatus = 'SHIP' | 'BLOCK' | 'RUNNING';

export type WorkloadKind =
  | '3d-scene-benchmark'
  | 'video-flythrough'
  | 'cuda-compute'
  | 'custom-gpu-script';

export type ArtifactKind =
  | 'screenshots'
  | 'video'
  | 'fps-telemetry'
  | 'compute-metrics'
  | 'logs';

export type SurfaceTarget =
  | 'jira-issue-panel'
  | 'jira-comment'
  | 'jira-workflow-gate'
  | 'confluence-macro'
  | 'bitbucket-pr-card'
  | 'bitbucket-merge-check';

export interface PerformanceSla {
  sourceTitle: string;
  sourceUrl?: string;
  targetGpu: string;
  resolution: string;
  minAvgFps: number;
  minOnePercentLowFps: number;
  maxVramGb: number;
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
  requestedArtifacts: ArtifactKind[];
  calculations: string[];
  acceptanceCriteria: string[];
  deliveryTargets: SurfaceTarget[];
  plannerEngine: 'vertex-gemini' | 'heuristic-agent';
  reasoningSteps: string[];
}

export interface GeneratedArtifact {
  kind: ArtifactKind;
  title: string;
  description: string;
  mimeType: string;
  metrics?: Record<string, string | number>;
  previewMeta?: Record<string, string | number>;
}

export interface GpuConfig {
  mode: ExecutionMode;
  gcpProjectId: string;
  gcpZone: string;
  gpuType: 'nvidia-l4' | 'nvidia-tesla-t4';
  machineType: 'g2-standard-4' | 'n1-standard-4';
  runnerImage: string;
  sprintBudgetUsd: number;
  defaultTtlMinutes: number;
  hasServiceAccountSecret?: boolean;
  webtriggerUrl?: string;
  callbackSecret?: string;
}

export interface GpuBenchmarkRun {
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
  intent?: string;
  plan?: GpuExecutionPlan;
  artifacts?: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
  mode: ExecutionMode;
  gpuModel: string;
  status: VerdictStatus;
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
  webrtcStreamUrl?: string;
  createdAt: string;
  completedAt?: string;
}

export interface PlaytestBugInput {
  issueKey: string;
  buildId: string;
  sceneName: string;
  coordinates: string;
  observedFps: number;
  note: string;
}
