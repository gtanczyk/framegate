import { createHmac } from 'node:crypto';

export interface PrContextSummary {
  issueKey: string;
  buildId: string;
  prTitle: string;
  sourceBranch: string;
}

export interface MergeCheckVerdict {
  success: boolean;
  message: string;
}

export interface RemoteGpuStatus {
  issueKey: string;
  sceneName: string;
  sla: {
    sourceTitle: string;
    minAvgFps: number;
    minOnePercentLowFps: number;
    maxVramGb: number;
    maxP99LatencyMs?: number;
  };
  latestRun: {
    buildId: string;
    status: 'SHIP' | 'BLOCK' | 'RUNNING';
    avgFps: number;
    onePercentLowFps: number;
    peakVramGb: number;
    shaderErrors: number;
    estimatedCostUsd?: number;
    intent?: string;
    summary: string;
    artifacts?: Array<{ kind: string; title: string }>;
    computeResults?: Record<string, string | number>;
  } | null;
}

export function signBridgeMessage(message: string, secret: string): string {
  return createHmac('sha256', secret).update(message).digest('hex');
}

/**
 * Extracts Jira Issue Key (e.g. ENG-142 / GAME-142) and build/branch identifier from a Bitbucket PR's
 * source branch name or title.
 */
export function extractIssueAndBuildFromPr(params: {
  title?: string;
  sourceBranch?: string;
  commitHash?: string;
}): PrContextSummary {
  const prTitle = (params.title || '').trim();
  const sourceBranch = (params.sourceBranch || '').trim();
  const combined = `${sourceBranch} ${prTitle}`;

  const issueMatch = combined.match(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/i);
  const issueKey = issueMatch ? issueMatch[1].toUpperCase() : 'ENG-142';

  const buildMatch = combined.match(/\b(build-\d+)\b/i);
  let buildId = buildMatch ? buildMatch[1].toLowerCase() : '';
  if (!buildId) {
    if (/broken|regres|141|bug|nan/i.test(combined)) {
      buildId = 'build-141';
    } else if (params.commitHash) {
      buildId = `commit-${params.commitHash.slice(0, 7)}`;
    } else if (sourceBranch) {
      buildId = sourceBranch;
    } else {
      buildId = 'fix/water-ssr';
    }
  }

  return {
    issueKey,
    buildId,
    prTitle: prTitle || `PR for ${issueKey}`,
    sourceBranch: sourceBranch || `fix/${issueKey.toLowerCase()}-gpu-verify`,
  };
}

/**
 * Evaluates whether Bitbucket `bitbucket:mergeCheck` allows or blocks merging the Pull Request.
 */
export function evaluateBitbucketMergeCheck(
  prCtx: PrContextSummary,
  gpuStatus: RemoteGpuStatus
): MergeCheckVerdict {
  const run = gpuStatus.latestRun;
  if (!run) {
    return {
      success: false,
      message: `FrameGate GPU Gate PENDING: No Cloud GPU verification found for ${prCtx.issueKey}. Trigger verification from the FrameGate PR card or Jira issue panel.`,
    };
  }

  if (run.status === 'RUNNING') {
    return {
      success: false,
      message: `FrameGate GPU Gate RUNNING: Ephemeral Spot GPU task (${run.buildId}) is still executing. Merge held until SLA telemetry completes.`,
    };
  }

  if (run.status !== 'SHIP') {
    return {
      success: false,
      message: `FrameGate MERGE BLOCKED (${prCtx.issueKey} · ${run.buildId}): ${run.summary}`,
    };
  }

  const artifactsList = (run.artifacts || []).map((a) => a.kind).join(', ') || 'telemetry';
  if (run.computeResults?.p99LatencyMs !== undefined) {
    return {
      success: true,
      message: `FrameGate GPU Gate PASSED (${prCtx.issueKey} · ${run.buildId}): throughput ${run.computeResults.throughput || 'verified'}, p99 ${run.computeResults.p99LatencyMs} ms, VRAM ${run.peakVramGb.toFixed(1)} GB <= ${gpuStatus.sla.maxVramGb} GB. Evidence: [${artifactsList}].`,
    };
  }

  return {
    success: true,
    message: `FrameGate GPU Gate PASSED (${prCtx.issueKey} · ${run.buildId}): ${run.avgFps.toFixed(
      1
    )} FPS, VRAM ${run.peakVramGb.toFixed(1)} GB <= ${
      gpuStatus.sla.maxVramGb
    } GB SLA. Evidence: [${artifactsList}].`,
  };
}

/**
 * Zero-config Sandbox generator for standalone Bitbucket PR testing before linking a remote Jira Webtrigger URL.
 */
export function buildSandboxPrStatus(
  prCtx: PrContextSummary,
  customIntent?: string
): RemoteGpuStatus {
  const isBroken = /141|broken|regres|fail|nan/i.test(
    `${prCtx.buildId} ${prCtx.sourceBranch} ${customIntent || ''}`
  );
  const wantVideo = /film|wideo|video|przelot|walkthrough|flythrough|lidar/i.test(
    customIntent || ''
  );
  const wantCompute = /cuda|pytorch|vllm|awq|policz|oblicz|latency|tflops/i.test(
    customIntent || ''
  );

  const artifacts: Array<{ kind: string; title: string }> = wantCompute
    ? [{ kind: 'compute-metrics', title: `CUDA / Tensor Core Telemetry (${prCtx.buildId})` }]
    : [
        { kind: 'screenshots', title: `Pixel-Aligned Render Diff (${prCtx.buildId} vs main)` },
        { kind: 'fps-telemetry', title: 'Frame-Time & VRAM Profile (nvidia-smi)' },
      ];

  if (wantVideo) {
    artifacts.push({
      kind: 'video',
      title: 'Headless Simulation Walkthrough (8.0s 1080p60 NVENC)',
    });
  }

  return {
    issueKey: prCtx.issueKey,
    sceneName: wantCompute ? 'vllm_llama3_8b_awq' : 'harbor_dock_pbr',
    sla: {
      sourceTitle: 'Confluence GPU Quality SLA (1080p Profile)',
      minAvgFps: 60,
      minOnePercentLowFps: 45,
      maxVramGb: 6.0,
      maxP99LatencyMs: 45.0,
    },
    latestRun: {
      buildId: prCtx.buildId,
      status: isBroken ? 'BLOCK' : 'SHIP',
      avgFps: wantCompute ? 0 : isBroken ? 27.8 : 78.4,
      onePercentLowFps: wantCompute ? 0 : isBroken ? 16.4 : 64.1,
      peakVramGb: isBroken ? 6.8 : 4.2,
      shaderErrors: isBroken ? 1 : 0,
      estimatedCostUsd: 0.011,
      intent:
        customIntent ||
        `Verify PR branch ${prCtx.sourceBranch} (${prCtx.issueKey}) on Spot L4 GPU against Confluence SLA and update Merge Check`,
      summary: isBroken
        ? `Avg frame rate 27.8 FPS < 60 FPS SLA; peak VRAM 6.8 GB > 6.0 GB; NaN specular shader regression detected.`
        : wantCompute
          ? `Sustained 1,482 tok/s on Spot L4 with p99 decode latency 31.2 ms <= 45.0 ms SLA.`
          : `Avg 78.4 FPS >= 60 FPS SLA, peak VRAM 4.2 GB <= 6.0 GB, 0.14% SSIM pixel delta.`,
      artifacts,
      computeResults: wantCompute
        ? {
            throughput: isBroken ? '412 tok/s' : '1,482 tok/s',
            p99LatencyMs: isBroken ? 64.8 : 31.2,
          }
        : undefined,
    },
  };
}
