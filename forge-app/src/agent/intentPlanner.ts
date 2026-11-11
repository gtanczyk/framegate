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

  // 1. Detect explicit build / branch reference inside NL intent if present
  const refMatch =
    rawIntent.match(/\b(build-\d+|pr-\d+|commit-[a-f0-9]{6,}|feature\/[a-zA-Z0-9._-]+|main|master)\b/i);
  const sourceRef = refMatch?.[1] || ctx.buildId || 'build-142';

  // 2. Classify workload kind from Natural Language intent
  const isCompute =
    /\b(cuda|pytorch|torch|llm|lora|model|trening|train|inferenc|benchmark oblicze|tflops|matrix|policz|oblicz|skrypt|python|tensor)\b/i.test(
      lower
    );
  const isVideo =
    /\b(film|wideo|video|mp4|webm|nagraj|przelot|flythrough|clip|klip|animacj|nagranie)\b/i.test(lower);
  const isCustomScript =
    !isCompute && /\b(bash|cmd|uruchom komend|blender|renderuj scenę w blender)\b/i.test(lower);

  let workloadKind: WorkloadKind = '3d-scene-benchmark';
  if (isCompute) workloadKind = 'cuda-compute';
  else if (isVideo) workloadKind = 'video-flythrough';
  else if (isCustomScript) workloadKind = 'custom-gpu-script';

  // 3. Decide requested output artifacts from NL intent
  const requestedArtifacts = new Set<ArtifactKind>();
  if (
    /\b(screen|zrzut|klatk|frame|diff|porówna|before\/after|obraz|png)\b/i.test(lower) ||
    workloadKind === '3d-scene-benchmark'
  ) {
    requestedArtifacts.add('screenshots');
  }
  if (isVideo || /\b(film|wideo|video|przelot|nagraj|mp4|webm)\b/i.test(lower)) {
    requestedArtifacts.add('video');
  }
  if (isCompute || /\b(policz|oblicz|metryk|latency|throughput|loss|czas|wynik)\b/i.test(lower)) {
    requestedArtifacts.add('compute-metrics');
  }
  if (
    workloadKind === '3d-scene-benchmark' ||
    workloadKind === 'video-flythrough' ||
    /\b(fps|vram|sla|wydajnoś|klatek)\b/i.test(lower)
  ) {
    requestedArtifacts.add('fps-telemetry');
  }
  if (/\b(log|shader|błęd|error|stderr|trace)\b/i.test(lower) || requestedArtifacts.size === 0) {
    requestedArtifacts.add('logs');
  }

  // Always include logs for auditability
  requestedArtifacts.add('logs');

  // 4. Determine packaging & VM execution recipe
  let detectedRuntime = 'Godot 4.3 Headless Vulkan + Xvfb';
  let entrypointCommand = `godot4 --headless --rendering-driver vulkan --path /workspace/${sourceRef} --scene "${ctx.sceneName}" --benchmark-frames 600`;
  let calculations: string[] = [
    'avg_fps (średni klatkaż z 600 klatek)',
    'p1_low_fps (1% najwolniejszych klatek)',
    'peak_vram_gb (szczyt pamięci z nvidia-smi)',
    'shader_compile_errors',
  ];
  let acceptanceCriteria: string[] = [
    `Avg FPS >= ${ctx.sla.minAvgFps} (${ctx.sla.sourceTitle})`,
    `1% Low FPS >= ${ctx.sla.minOnePercentLowFps}`,
    `Peak VRAM <= ${ctx.sla.maxVramGb} GB`,
    'Zero błędów kompilacji shaderów Vulkan',
  ];

  if (workloadKind === 'video-flythrough') {
    detectedRuntime = 'Godot 4.3 Vulkan + Xvfb + FFmpeg NVENC Recorder';
    entrypointCommand = `xvfb-run -s "-screen 0 1920x1080x24" ffmpeg-nvenc-wrap --duration 6s --out /artifacts/flythrough.webm -- godot4 --rendering-driver vulkan --path /workspace/${sourceRef} --camera-spline flythrough`;
    calculations = [
      'avg_fps_during_recording',
      'frame_time_jitter_ms',
      'peak_vram_gb',
      'encoded_video_bitrate_mbps',
    ];
  } else if (workloadKind === 'cuda-compute') {
    detectedRuntime = 'Python 3.11 + PyTorch 2.5 CUDA 12.4 + nvidia-smi';
    entrypointCommand = `python3 /workspace/${sourceRef}/gpu_workload.py --device cuda:0 --precision fp16 --emit-json /artifacts/compute_metrics.json`;
    calculations = [
      'throughput_ops_per_sec (przepustowość GPU)',
      'p99_latency_ms (opóźnienie 99. percentyla)',
      'fp16_tflops (efektywna moc obliczeniowa)',
      'peak_vram_gb',
    ];
    acceptanceCriteria = [
      'Kod wyjścia procesu == 0 (brak OOM / NaN)',
      'p99 Latency <= 25.0 ms',
      `Peak VRAM <= ${ctx.sla.maxVramGb} GB`,
    ];
  } else if (workloadKind === 'custom-gpu-script') {
    detectedRuntime = 'Ubuntu 22.04 CUDA 12.4 + Blender / Custom CLI';
    entrypointCommand = `bash /workspace/${sourceRef}/run_gpu_task.sh --output /artifacts`;
    calculations = ['wall_time_sec', 'peak_vram_gb', 'gpu_utilization_pct'];
  }

  // 5. Decide surface routing targets based on context + NL intent
  const deliveryTargets = new Set<SurfaceTarget>([
    'jira-issue-panel',
    'jira-comment',
    'jira-workflow-gate',
  ]);
  if (
    ctx.originSurface === 'confluence' ||
    /\b(confluence|makro|macro|specyfikacj|dokumentacj)\b/i.test(lower)
  ) {
    deliveryTargets.add('confluence-macro');
  } else {
    // Keep Confluence macro live-synced via shared issue runs store
    deliveryTargets.add('confluence-macro');
  }
  if (
    ctx.originSurface === 'bitbucket' ||
    /\b(bitbucket|pr\b|pull request|merge|branch|gałąź)\b/i.test(lower)
  ) {
    deliveryTargets.add('bitbucket-pr-card');
    deliveryTargets.add('bitbucket-merge-check');
  }

  const artifactsList = Array.from(requestedArtifacts);
  const targetsList = Array.from(deliveryTargets);

  const reasoningSteps = [
    `Zrozumiano intencję NL dla ${ctx.issueKey}: sklasyfikowano zadanie jako "${workloadKind}" na źródle "${sourceRef}".`,
    `Strategia pakowania: środowisko "${detectedRuntime}" na karcie ${ctx.config.gpuType.toUpperCase()} (${ctx.config.gcpZone}).`,
    `Zaplanowano zbiór artefaktów [${artifactsList.join(', ')}] oraz wyliczenie metryk: ${calculations.slice(0, 3).join(', ')}.`,
    `Wynik i werdykt SLA zostaną automatycznie dostarczone na powierzchnie: [${targetsList.join(', ')}].`,
  ];

  return {
    intent:
      rawIntent ||
      `Zweryfikuj ${sourceRef} na scenie "${ctx.sceneName}" względem budżetu SLA z Confluence i zbierz screenshoty oraz telemetrię FPS/VRAM.`,
    workloadKind,
    packaging: {
      sourceRef,
      detectedRuntime,
      containerImage: ctx.config.runnerImage,
      entrypointCommand,
    },
    requestedArtifacts: artifactsList,
    calculations,
    acceptanceCriteria,
    deliveryTargets: targetsList,
    plannerEngine: 'heuristic-agent',
    reasoningSteps,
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
