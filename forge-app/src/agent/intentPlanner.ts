import { mintGcpAccessToken } from '../gcp/computeClient';
import {
  ArtifactKind,
  GpuConfig,
  GpuExecutionPlan,
  PerformanceSla,
  SurfaceTarget,
  WorkloadKind,
} from '../types';

export interface IntentPlanningContext {
  intent: string;
  issueKey: string;
  buildId?: string;
  sceneName: string;
  sla: PerformanceSla;
  config: GpuConfig;
  originSurface?: 'jira' | 'confluence' | 'bitbucket' | 'rovo' | 'mcp';
  serviceAccountRaw?: string;
}

/**
 * Deterministic multi-lingual (PL + EN) Agentic Planner.
 * Translates any Natural Language GPU intent + Jira/Confluence/Bitbucket context into a concrete
 * packaging strategy, VM execution command, artifact collection list, calculations, and surface targets.
 */
export function synthesizeExecutionPlanLocally(ctx: IntentPlanningContext): GpuExecutionPlan {
  const rawIntent = (ctx.intent || '').trim();
  const lower = rawIntent.toLowerCase();

  // 1. Detect explicit branch, PR, commit, or build reference inside NL intent (EN + PL)
  const refMatch = rawIntent.match(
    /\b((?:fix|feat|feature|candidate|sim|perf|chore|hotfix)\/[a-zA-Z0-9._-]+|build-\d+|pr-\d+|commit-[a-f0-9]{6,}|main|master)\b/i
  );
  const sourceRef = refMatch?.[1] || ctx.buildId || 'candidate/head';

  // 2. Classify workload kind from Natural Language intent (accepts both English and Polish)
  const isCompute =
    /\b(cuda|pytorch|torch|vllm|llama|awq|fp16|int4|llm|lora|model|trening|train|inferenc|benchmark oblicze|tflops|matrix|policz|oblicz|skrypt|python|tensor|latency|throughput|tok\/s)\b/i.test(
      lower
    );
  const isVideo =
    /\b(film|wideo|video|mp4|webm|nagraj|przelot|flythrough|walkthrough|lidar|amr|isaac|robot|clip|klip|animacj|nagranie|scrubber)\b/i.test(
      lower
    );
  const isCustomScript =
    !isCompute && /\b(bash|cmd|uruchom komend|blender|renderuj scenę w blender)\b/i.test(lower);

  let workloadKind: WorkloadKind = '3d-scene-benchmark';
  if (isCompute) workloadKind = 'cuda-compute';
  else if (isVideo) workloadKind = 'video-flythrough';
  else if (isCustomScript) workloadKind = 'custom-gpu-script';

  // 3. Decide requested output artifacts from NL intent
  const requestedArtifacts = new Set<ArtifactKind>();
  if (
    workloadKind === '3d-scene-benchmark' ||
    (!isCompute && /\b(screen|zrzut|klatk|frame|diff|porówna|before\/after|obraz|png|ssim|render|shader|pbr|ssr)\b/i.test(lower))
  ) {
    requestedArtifacts.add('screenshots');
  }
  if (isVideo || /\b(film|wideo|video|przelot|walkthrough|flythrough|nagraj|mp4|webm)\b/i.test(lower)) {
    requestedArtifacts.add('video');
  }
  if (isCompute || /\b(policz|oblicz|metryk|latency|throughput|tflops|loss|wynik)\b/i.test(lower)) {
    requestedArtifacts.add('compute-metrics');
  }
  if (
    workloadKind === '3d-scene-benchmark' ||
    workloadKind === 'video-flythrough' ||
    /\b(fps|vram|sla|wydajnoś|klatek)\b/i.test(lower)
  ) {
    requestedArtifacts.add('fps-telemetry');
  }
  requestedArtifacts.add('logs');

  // 4. Determine packaging, container profile, calculations, SLA criteria & FinOps estimate
  const ttlSeconds = Math.max(60, (ctx.config.defaultTtlMinutes || 10) * 60);
  let estimatedCostUsd = 0.011;
  let detectedRuntime = 'Vulkan 1.3 Headless + Xvfb + SSIM Frame Comparator';
  let containerImage = ctx.config.runnerImage || 'ghcr.io/gtanczyk/framegate-vulkan-runner:4.3';
  let entrypointCommand = `framegate-vulkan-bench --ref "${sourceRef}" --scene "${ctx.sceneName}" --frames 600 --resolution 1920x1080 --ssim-baseline main`;
  let calculations: string[] = [
    'ssim_pixel_diff_pct',
    'avg_fps (600-frame window)',
    'p1_low_fps (99th percentile frame time)',
    'peak_vram_gb (nvidia-smi)',
  ];
  let acceptanceCriteria: string[] = [
    `Avg Frame Rate >= ${ctx.sla.minAvgFps} FPS (${ctx.sla.sourceTitle})`,
    `1% Low Frame Rate >= ${ctx.sla.minOnePercentLowFps} FPS`,
    `Peak GPU Memory <= ${ctx.sla.maxVramGb.toFixed(1)} GB`,
    'Zero Vulkan shader compilation or NaN pixel artifacts',
  ];

  if (workloadKind === 'video-flythrough') {
    estimatedCostUsd = 0.015;
    detectedRuntime = 'Headless Physics & Sensor Sim + NVENC H.264/VP9 Recorder';
    containerImage = 'ghcr.io/gtanczyk/framegate-sim-nvenc:2026.1';
    entrypointCommand = `xvfb-run -s "-screen 0 1920x1080x24" framegate-sim-record --ref "${sourceRef}" --suite "${ctx.sceneName}" --duration 8s --nvenc --out /artifacts/walkthrough.mp4`;
    calculations = [
      'frame_time_p99_spike_ms',
      'avg_fps_during_capture',
      'obstacle_clearance_min_m',
      'peak_vram_gb',
    ];
    acceptanceCriteria = [
      `Sustained Simulation >= ${ctx.sla.minAvgFps} FPS`,
      `1% Low >= ${ctx.sla.minOnePercentLowFps} FPS`,
      `Peak GPU Memory <= ${ctx.sla.maxVramGb.toFixed(1)} GB`,
    ];
  } else if (workloadKind === 'cuda-compute') {
    estimatedCostUsd = 0.012;
    const maxP99 = ctx.sla.maxP99LatencyMs ?? 45.0;
    detectedRuntime = 'CUDA 12.4 + PyTorch 2.5 + vLLM AWQ Benchmark Suite';
    containerImage = 'nvcr.io/nvidia/pytorch:24.10-py3';
    entrypointCommand = `python3 bench_gpu_compute.py --ref "${sourceRef}" --device cuda:0 --dtype fp16 --requests 1024 --json-out /artifacts/compute_metrics.json`;
    calculations = [
      'token_throughput_per_sec',
      'decode_latency_percentiles_ms (p50/p90/p95/p99)',
      'tensor_core_fp16_tflops',
      'peak_allocated_vram_gb',
    ];
    acceptanceCriteria = [
      'Process exit code == 0 (zero CUDA OOM / NaN)',
      `p99 Decode Latency <= ${maxP99.toFixed(1)} ms (${ctx.sla.sourceTitle})`,
      `Peak Allocated VRAM <= ${ctx.sla.maxVramGb.toFixed(1)} GB`,
    ];
  } else if (workloadKind === 'custom-gpu-script') {
    estimatedCostUsd = 0.013;
    detectedRuntime = 'Ubuntu 22.04 CUDA 12.4 + Declarative .framegate.yml Runner';
    entrypointCommand = `framegate-exec --ref "${sourceRef}" --profile default --artifacts /artifacts`;
    calculations = ['wall_time_sec', 'peak_vram_gb', 'gpu_sm_utilization_pct'];
  }

  // 5. Decide surface routing targets based on context + NL intent
  const deliveryTargets = new Set<SurfaceTarget>([
    'jira-issue-panel',
    'jira-comment',
    'jira-workflow-gate',
    'confluence-macro',
  ]);
  if (
    ctx.originSurface === 'bitbucket' ||
    /\b(bitbucket|pr\b|pull request|merge|branch|gałąź|fix\/|feat\/|candidate\/|sim\/)\b/i.test(lower)
  ) {
    deliveryTargets.add('bitbucket-pr-card');
    deliveryTargets.add('bitbucket-merge-check');
  }

  const artifactsList = Array.from(requestedArtifacts);
  const targetsList = Array.from(deliveryTargets);

  const reasoningSteps = [
    `Classified NL intent for ${ctx.issueKey} -> workload "${workloadKind}" targeting ref "${sourceRef}".`,
    `Selected ephemeral Spot ${ctx.config.gpuType.toUpperCase()} (${ctx.config.gcpZone}, hard TTL ${ttlSeconds}s, est. $${estimatedCostUsd.toFixed(3)}) with runtime "${detectedRuntime}".`,
    `Scheduled artifact collection [${artifactsList.join(', ')}] and telemetry evaluation against ${ctx.sla.sourceTitle}.`,
    `Configured verdict & evidence delivery to [${targetsList.join(', ')}].`,
  ];

  return {
    intent:
      rawIntent ||
      `Verify ${sourceRef} on workload "${ctx.sceneName}" against Confluence GPU SLA thresholds and capture visual/telemetry evidence.`,
    workloadKind,
    packaging: {
      sourceRef,
      detectedRuntime,
      containerImage,
      entrypointCommand,
    },
    requestedArtifacts: artifactsList,
    calculations,
    acceptanceCriteria,
    deliveryTargets: targetsList,
    plannerEngine: 'heuristic-agent',
    reasoningSteps,
    estimatedCostUsd,
    ttlSeconds,
  };
}

/**
 * Orchestrates Execution Plan synthesis:
 * In Live GCP mode with a Service Account, optionally invokes Vertex AI Gemini (`gemini-2.5-flash`)
 * to refine the execution plan from arbitrary Natural Language, falling back cleanly to the
 * deterministic planner if Vertex AI API is not enabled on the project yet.
 */
export async function synthesizeGpuExecutionPlan(
  ctx: IntentPlanningContext
): Promise<GpuExecutionPlan> {
  const basePlan = synthesizeExecutionPlanLocally(ctx);

  if (ctx.config.mode !== 'gcp' || !ctx.serviceAccountRaw || !ctx.config.gcpProjectId) {
    return basePlan;
  }

  try {
    const token = await mintGcpAccessToken(ctx.serviceAccountRaw);
    const region = ctx.config.gcpZone.split('-').slice(0, 2).join('-') || 'us-central1';
    const endpoint = `https://${region}-aiplatform.googleapis.com/v1/projects/${ctx.config.gcpProjectId}/locations/${region}/publishers/google/models/gemini-2.5-flash:generateContent`;

    const systemPrompt = [
      'You are the FrameGate Cloud GPU Packaging & Execution Planner Agent inside Atlassian Jira/Confluence/Bitbucket.',
      'Given a Natural Language intent and issue SLA context, return ONLY valid JSON matching:',
      '{ "workloadKind": "3d-scene-benchmark"|"video-flythrough"|"cuda-compute"|"custom-gpu-script",',
      '  "detectedRuntime": string, "entrypointCommand": string,',
      '  "requestedArtifacts": Array<"screenshots"|"video"|"fps-telemetry"|"compute-metrics"|"logs">,',
      '  "calculations": string[], "acceptanceCriteria": string[], "reasoningSteps": string[] }',
    ].join('\n');

    const userPrompt = JSON.stringify({
      intent: ctx.intent,
      issueKey: ctx.issueKey,
      buildId: basePlan.packaging.sourceRef,
      sceneName: ctx.sceneName,
      sla: ctx.sla,
      originSurface: ctx.originSurface || 'jira',
    });

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) {
        const parsed = JSON.parse(text) as Partial<{
          workloadKind: WorkloadKind;
          detectedRuntime: string;
          entrypointCommand: string;
          requestedArtifacts: ArtifactKind[];
          calculations: string[];
          acceptanceCriteria: string[];
          reasoningSteps: string[];
        }>;

        return {
          ...basePlan,
          workloadKind: parsed.workloadKind || basePlan.workloadKind,
          packaging: {
            ...basePlan.packaging,
            detectedRuntime: parsed.detectedRuntime || basePlan.packaging.detectedRuntime,
            entrypointCommand: parsed.entrypointCommand || basePlan.packaging.entrypointCommand,
          },
          requestedArtifacts:
            Array.isArray(parsed.requestedArtifacts) && parsed.requestedArtifacts.length > 0
              ? parsed.requestedArtifacts
              : basePlan.requestedArtifacts,
          calculations:
            Array.isArray(parsed.calculations) && parsed.calculations.length > 0
              ? parsed.calculations
              : basePlan.calculations,
          acceptanceCriteria:
            Array.isArray(parsed.acceptanceCriteria) && parsed.acceptanceCriteria.length > 0
              ? parsed.acceptanceCriteria
              : basePlan.acceptanceCriteria,
          reasoningSteps:
            Array.isArray(parsed.reasoningSteps) && parsed.reasoningSteps.length > 0
              ? parsed.reasoningSteps
              : basePlan.reasoningSteps,
          plannerEngine: 'vertex-gemini',
        };
      }
    }
  } catch (err) {
    console.warn('[FrameGate] Vertex Gemini planner fallback to heuristic agent:', err);
  }

  return basePlan;
}
