import { GpuBenchmarkRun, PerformanceSla } from '../types';

export interface WorkflowValidationResult {
  result: boolean;
  errorMessage?: string;
}

/**
 * Pure Jira Workflow Validator evaluator (`jira:workflowValidator`).
 * Blocks transitioning a Jira issue to Done / Ready for Release unless the latest
 * Cloud GPU benchmark run has passed all Confluence SLA thresholds (`status === 'SHIP'`).
 */
export function evaluateWorkflowTransitionGate(
  issueKey: string,
  runs: GpuBenchmarkRun[],
  sla?: PerformanceSla
): WorkflowValidationResult {
  if (!runs || runs.length === 0) {
    const budgetHint = sla
      ? ` (wymagane min. ${sla.minAvgFps} FPS, <= ${sla.maxVramGb} GB VRAM)`
      : '';
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate: Zadanie ${issueKey} nie ma jeszcze zweryfikowanego przebiegu Cloud GPU${budgetHint}. Uruchom benchmark w panelu FrameGate przed zamknięciem zgłoszenia.`,
    };
  }

  const latest = runs[0];
  if (latest.status === 'RUNNING') {
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate: Benchmark Cloud GPU dla ${issueKey} (${latest.buildId}) nadal trwa na maszynie ${latest.gpuModel}. Poczekaj na werdykt SLA.`,
    };
  }

  if (latest.status !== 'SHIP') {
    return {
      result: false,
      errorMessage: `FrameGate GPU Gate ZABLOKOWANY (${latest.buildId}): ${latest.summary}`,
    };
  }

  return { result: true };
}
