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
  };
  latestRun: {
    buildId: string;
    status: 'SHIP' | 'BLOCK' | 'RUNNING';
    avgFps: number;
    onePercentLowFps: number;
    peakVramGb: number;
    shaderErrors: number;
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
 * Extracts Jira Issue Key (e.g. GAME-142) and build/branch identifier from a Bitbucket PR's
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
  const issueKey = issueMatch ? issueMatch[1].toUpperCase() : 'GAME-142';

  const buildMatch = combined.match(/\b(build-\d+)\b/i);
  let buildId = buildMatch ? buildMatch[1].toLowerCase() : '';
  if (!buildId) {
    if (/broken|regres|141|bug/i.test(combined)) {
      buildId = 'build-141';
    } else if (params.commitHash) {
      buildId = `commit-${params.commitHash.slice(0, 7)}`;
    } else {
      buildId = 'build-142';
    }
  }

  return {
    issueKey,
    buildId,
    prTitle: prTitle || `PR for ${issueKey}`,
    sourceBranch: sourceBranch || `feature/${issueKey}`,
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
      message: `FrameGate GPU Gate: Brak weryfikacji GPU dla ${prCtx.issueKey}. Zleć intencję w karcie FrameGate na PR lub w Jirze.`,
    };
  }

  if (run.status === 'RUNNING') {
    return {
      success: false,
      message: `FrameGate GPU Gate: Zadanie GPU (${run.buildId}) nadal wykonuje się w chmurze. Merge wstrzymany do zakończenia pomiarów.`,
    };
  }

  if (run.status !== 'SHIP') {
    return {
      success: false,
      message: `FrameGate ZABLOKOWAŁ MERGE (${prCtx.issueKey} • ${run.buildId}): ${run.summary}`,
    };
  }

  const artifactsList = (run.artifacts || []).map((a) => a.kind).join(', ') || 'telemetry';
  return {
    success: true,
    message: `FrameGate GPU Gate PASSED (${prCtx.issueKey} • ${run.buildId}): ${run.avgFps.toFixed(
      1
    )} FPS, VRAM ${run.peakVramGb.toFixed(1)} GB <= ${
      gpuStatus.sla.maxVramGb
    } GB SLA. Zebrane artefakty: [${artifactsList}].`,
  };
}

/**
 * Zero-config Sandbox generator so judges & Bitbucket workspaces can test PR Cards & Merge Checks
 * even before linking a remote Jira Webtrigger URL.
 */
export function buildSandboxPrStatus(
  prCtx: PrContextSummary,
  customIntent?: string
): RemoteGpuStatus {
  const isBroken = /141|broken|regres|fail/i.test(
    `${prCtx.buildId} ${prCtx.sourceBranch} ${customIntent || ''}`
  );
  const wantVideo = /film|wideo|video|przelot/i.test(customIntent || '');
  const wantCompute = /cuda|pytorch|policz|oblicz|latency|tflops/i.test(customIntent || '');

  const artifacts: Array<{ kind: string; title: string }> = [
    { kind: 'screenshots', title: `Porównanie klatek PR (${prCtx.buildId})` },
    { kind: 'fps-telemetry', title: 'Profil FPS + VRAM (nvidia-smi)' },
  ];
  if (wantVideo) {
    artifacts.push({ kind: 'video', title: 'Nagranie 6s przelotu kamery (1080p60 WebM)' });
  }
  if (wantCompute) {
    artifacts.push({ kind: 'compute-metrics', title: 'Obliczenia CUDA FP16 (Latency & TFLOPS)' });
  }

  return {
    issueKey: prCtx.issueKey,
    sceneName: 'Mroczne Bagna (Level_Swamp_03)',
    sla: {
      sourceTitle: 'Confluence: Performance Budget Q4 (1080p)',
      minAvgFps: 60,
      minOnePercentLowFps: 45,
      maxVramGb: 6.0,
    },
    latestRun: {
      buildId: prCtx.buildId,
      status: isBroken ? 'BLOCK' : 'SHIP',
      avgFps: isBroken ? 28.4 : 78.4,
      onePercentLowFps: isBroken ? 16.2 : 62.1,
      peakVramGb: isBroken ? 6.8 : 4.1,
      shaderErrors: isBroken ? 1 : 0,
      intent:
        customIntent ||
        `Zweryfikuj PR (${prCtx.sourceBranch}) dla ${prCtx.issueKey}: zbierz screenshoty, policz FPS/VRAM i wystaw Merge Check`,
      summary: isBroken
        ? `Średnie FPS 28.4 < 60 FPS wymagane w Confluence; szczytowe VRAM 6.8 GB > 6.0 GB; błąd shadera Vulkan.`
        : `Średnie 78.4 FPS >= 60 FPS SLA, VRAM 4.1 GB <= 6.0 GB, zero błędów shaderów.`,
      artifacts,
      computeResults: wantCompute
        ? { throughput: isBroken ? '412 tok/s' : '1,480 tok/s', p99LatencyMs: isBroken ? 64.8 : 16.4 }
        : undefined,
    },
  };
}
