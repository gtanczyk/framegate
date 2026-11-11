export type ExecutionMode = 'sandbox' | 'gcp';

export type VerdictStatus = 'SHIP' | 'BLOCK' | 'RUNNING';

export interface PerformanceSla {
  sourceTitle: string;
  sourceUrl?: string;
  targetGpu: string;
  resolution: string;
  minAvgFps: number;
  minOnePercentLowFps: number;
  maxVramGb: number;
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
}

export interface GpuBenchmarkRun {
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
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
