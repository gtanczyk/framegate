export type ExecutionMode = 'sandbox' | 'gcp';

export type BillingMode = 'sandbox' | 'byoc' | 'managed';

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
  maxP99LatencyMs?: number;
  /** Max share of pixels (in %) allowed to differ from the baseline render. Unset = not gated. */
  maxVisualDiffPct?: number;
  /** Keys overridden by the repository's `.framegate.yml` `sla:` section. */
  overriddenByRepoPolicy?: string[];
}

/** Scene benchmark parameters the runner honours (intent plan > .framegate.yml > runner defaults). */
export interface BenchmarkParams {
  scene?: string;
  resolution?: string;
  frames?: number;
  warmupFrames?: number;
  baselineRef?: string;
  videoSeconds?: number;
}

export type PlannerEngine = 'claude-managed-agent';

/** Where an in-flight run currently is. */
export type RunPhase = 'planning' | 'provisioning' | 'executing';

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
  plannerEngine: PlannerEngine;
  /** Model the planner agent runs on. */
  plannerModel?: string;
  /** Managed Agents session that produced this plan (traceable in the Claude Console). */
  plannerSessionId?: string;
  /** True when the agent had the project repository mounted while planning. */
  plannerInspectedRepository?: boolean;
  benchmark?: BenchmarkParams;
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
  kind: ArtifactKind;
  title: string;
  description: string;
  mimeType: string;
  /** For screenshots/video: which render this file is. */
  role?: 'baseline' | 'candidate' | 'diff';
  filename?: string;
  base64Data?: string;
  jiraAttachmentId?: string;
  downloadUrl?: string;
  thumbnailUrl?: string;
  gcsUri?: string;
  sizeBytes?: number;
  metrics?: Record<string, string | number>;
  previewMeta?: Record<string, string | number>;
}

export interface GpuConfig {
  mode: ExecutionMode;
  billingMode?: BillingMode;
  gcpProjectId: string;
  gcpZone: string;
  /** `cpu-software` runs the same pipeline on a CPU-only VM with lavapipe (software Vulkan). */
  gpuType: 'nvidia-l4' | 'nvidia-tesla-t4' | 'cpu-software';
  machineType: 'g2-standard-4' | 'n1-standard-4' | 'e2-standard-4';
  runnerImage: string;
  /** Git URL of the project under test; the runner checks out candidate + baseline refs from it. */
  projectRepoUrl?: string;
  /** Optional directory of the Godot project inside the repository. */
  projectSubdir?: string;
  hasProjectRepoToken?: boolean;
  /** Boot image for the GPU VM (needs NVIDIA driver + Docker + nvidia-container-toolkit). */
  vmSourceImage?: string;
  gcsBucket?: string;
  sprintBudgetUsd: number;
  maxCostPerRunUsd?: number;
  maxConcurrentVms?: number;
  hardCapStop?: boolean;
  requireApprovalForA100?: boolean;
  artifactRetentionDays?: number;
  defaultTtlMinutes: number;
  hasServiceAccountSecret?: boolean;
  /** True when the Jira admin stored an encrypted ANTHROPIC_API_KEY for this installation. */
  hasAnthropicApiKey?: boolean;
  /** Claude model used by the installation's Managed Agent intent planner. */
  plannerModel?: string;
  /** Optional pre-provisioned Managed Agent id in the customer's Anthropic account. */
  plannerAgentId?: string;
  /** Optional pre-provisioned Managed Agent environment id in the customer's Anthropic account. */
  plannerEnvironmentId?: string;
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
  /** Set while status is RUNNING. */
  phase?: RunPhase;
  /** Set when planning failed or the runner could not execute the plan; the gate blocks and shows this text. */
  error?: string;
  /** What was actually measured and on what (engine, Vulkan adapter, frame count...). */
  measurement?: Record<string, string | number | boolean | null>;
  baseline?: { ref?: string; commit?: string; avgFps?: number; onePercentLowFps?: number };
  renderDiff?: RenderDiffSummary;
  /** SLA actually applied to this run (Confluence SLA with `.framegate.yml` overrides). */
  effectiveSla?: PerformanceSla;
  /** True for Evaluation Sandbox runs: numbers are simulated, nothing was executed on a GPU. */
  simulated?: boolean;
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
  /** Zone the run's VM was created in (after any Spot stock-out fallback). */
  vmZone?: string;
  /** Tail of the VM's serial console (port 1), refreshed while the run is RUNNING. */
  serialTail?: string;
  serialFetchedAt?: string;
  vmTerminated: boolean;
  webrtcStreamUrl?: string;
  createdAt: string;
  completedAt?: string;
}

export interface RenderDiffSummary {
  changedPixelPct: number;
  ssim: number;
  meanAbsDelta?: number;
  maxDelta?: number;
  threshold?: number;
  width?: number;
  height?: number;
  frame?: number;
  baselineRef?: string;
  baselineSha?: string;
  changedBBox?: number[] | null;
  frames?: Array<{ frame: number; changedPixelPct: number; ssim: number }>;
}

export interface PlaytestBugInput {
  issueKey: string;
  buildId: string;
  sceneName: string;
  coordinates: string;
  observedFps: number;
  note: string;
}
