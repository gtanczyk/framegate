import { GpuBenchmarkRun, PerformanceSla } from '../types';

export interface WorkflowValidationResult {
  result: boolean;
  errorMessage?: string;
}

/**
 * Pure Jira Workflow Validator evaluator (`jira:workflowValidator`).
 * Blocks transitioning a Jira issue to Done / Ready for Release unless the latest
 * Cloud GPU verification run has passed all Confluence SLA thresholds (`status === 'SHIP'`).
 */
export function evaluateWorkflowTransitionGate(
  issueKey: string,
  runs: GpuBenchmarkRun[],
  sla?: PerformanceSla
): WorkflowValidationResult {
  if (!runs || runs.length === 0) {
    const budgetHint = sla
      ? ` (requires >= ${sla.minAvgFps} FPS or <= ${sla.maxP99LatencyMs ?? 45} ms p99, <= ${sla.maxVramGb} GB VRAM)`
      : '';
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate BLOCKED: Issue ${issueKey} has no verified Cloud GPU run yet${budgetHint}. Run verification in the FrameGate panel before transitioning.`,
    };
  }

  const latest = runs[0];
  if (latest.status === 'RUNNING') {
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate PENDING: Cloud GPU verification for ${issueKey} (${latest.buildId}) is still running on ${latest.gpuModel}. Wait for the SLA verdict.`,
    };
  }

  if (latest.status !== 'SHIP') {
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate BLOCKED (${latest.buildId}): ${latest.summary}`,
    };
  }

  return { result: true };
}
