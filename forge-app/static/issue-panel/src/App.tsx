import React, { useEffect, useState } from 'react';
import { invoke, view } from '@forge/bridge';

type BillingMode = 'sandbox' | 'byoc' | 'managed';
type WorkloadKind = '3d-scene-benchmark' | 'video-flythrough' | 'cuda-compute' | 'custom-gpu-script';

interface PerformanceSla {
  sourceTitle: string;
  sourceUrl?: string;
  targetGpu: string;
  resolution: string;
  minAvgFps: number;
  minOnePercentLowFps: number;
  maxVramGb: number;
  maxP99LatencyMs?: number;
}

interface GpuExecutionPlan {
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

interface VideoTimelineEvent {
  timeSec: number;
  label: string;
  frameTimeMs: number;
  severity: 'nominal' | 'spike';
}

interface GeneratedArtifact {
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

interface GpuConfig {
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

interface ProjectSpendSummary {
  projectKey: string;
  runs: number;
  spendUsd: number;
}

interface GpuBenchmarkRun {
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

const SCENARIO_PRESETS: Array<{ label: string; ref: string; intent: string; estCost: string }> = [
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
    label: 'Sim video walkthrough',
    ref: 'sim/amr-lidar',
    estCost: '~$0.015',
    intent:
      'Run 8s headless AMR warehouse LiDAR simulation on sim/amr-lidar, record 1080p60 NVENC walkthrough video, and annotate frame-time spikes',
  },
  {
    label: 'CUDA / vLLM latency',
    ref: 'feat/awq-kernel',
    estCost: '~$0.012',
    intent:
      'Benchmark vLLM Llama-3-8B AWQ on Spot L4 for feat/awq-kernel, compute token throughput, p50-p99 decode latency, and Tensor Core TFLOPS',
  },
];

const FRAMEGATE_YAML_SNIPPET = `# .framegate.yml (optional repo-level allowlist & container profile)
version: 1
gpu:
  tier: nvidia-l4          # T4 | L4 (default) | A100 (requires lead approval)
  ttlSeconds: 600          # Hard hypervisor auto-DELETE ceiling
profiles:
  render-diff:
    image: ghcr.io/gtanczyk/framegate-vulkan-runner:4.3
    command: framegate-vulkan-bench --frames 600 --ssim-baseline main
    allowFlags: [--scene, --resolution, --ref]
  sim-walkthrough:
    image: ghcr.io/gtanczyk/framegate-sim-nvenc:2026.1
    command: framegate-sim-record --duration 8s --nvenc
  cuda-bench:
    image: nvcr.io/nvidia/pytorch:24.10-py3
    command: python3 bench_gpu_compute.py --dtype fp16 --requests 1024`;

async function callBackend<T>(functionKey: string, payload?: Record<string, unknown>): Promise<T> {
  const res = await invoke<T>(functionKey, payload);
  if (res && typeof res === 'object' && 'body' in res && 'metadata' in res) {
    return (res as { body: T }).body;
  }
  return res as T;
}

function FrameGateMark() {
  return (
    <span className="fg-brand-mark" aria-hidden="true">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
        <rect x="2" y="2" width="5" height="5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="9" y="2" width="5" height="5" fill="currentColor" />
        <rect x="2" y="9" width="5" height="5" fill="currentColor" />
        <rect x="9" y="9" width="5" height="5" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </span>
  );
}

function DeveloperSetupGuide() {
  return (
    <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="fg-grid-2">
        <div className="fg-panel" style={{ padding: 12 }}>
          <div className="fg-row" style={{ marginBottom: 6 }}>
            <strong style={{ fontSize: 12.5 }}>Mode A · Declarative .framegate.yml</strong>
            <span className="fg-pill fg-pill-pass">Recommended · Secure</span>
          </div>
          <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-secondary)' }}>
            Natural language intents map strictly onto repository-approved container images and
            whitelisted CLI flags — preventing arbitrary shell execution from issue comments.
          </p>
          <pre className="fg-console mono">{FRAMEGATE_YAML_SNIPPET}</pre>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="fg-panel" style={{ padding: 12 }}>
            <div className="fg-row" style={{ marginBottom: 6 }}>
              <strong style={{ fontSize: 12.5 }}>Mode B · Zero-Config Auto-Discovery</strong>
              <span className="fg-pill">Day-0 Onboarding</span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
              If a repository has no <code className="mono">.framegate.yml</code>, the Packaging
              Agent inspects the linked Jira Development branch / Bitbucket PR for{' '}
              <code className="mono">Dockerfile.gpu</code>, <code className="mono">bench_*.py</code>
              , or <code className="mono">project.godot</code> and selects a matching Spot image.
            </p>
          </div>

          <div className="fg-panel" style={{ padding: 12 }}>
            <strong style={{ fontSize: 12.5, display: 'block', marginBottom: 6 }}>
              3-Step Atlassian Surface Wiring
            </strong>
            <ol
              style={{
                margin: 0,
                paddingLeft: 18,
                fontSize: 12,
                color: 'var(--text-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <li>
                <strong>Confluence SLA Spec:</strong> Insert <code className="mono">/FrameGate GPU SLA</code>{' '}
                on your engineering spec page and link it to the Jira issue (FPS, VRAM, or p99 ms).
              </li>
              <li>
                <strong>Jira Workflow Gate:</strong> Add validator{' '}
                <code className="mono">FrameGate GPU Quality Gate</code> on transition to{' '}
                <em>Done / Ready for Release</em>.
              </li>
              <li>
                <strong>Bitbucket Cloud PRs:</strong> Set{' '}
                <code className="mono">FRAMEGATE_JIRA_WEBTRIGGER_URL</code> and{' '}
                <code className="mono">FRAMEGATE_HMAC_SECRET</code> in Repository Variables to sync
                PR Merge Checks.
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

function AdminControlPlaneView() {
  const [tab, setTab] = useState<'finops' | 'devsetup'>('finops');
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [saJson, setSaJson] = useState('');
  const [spend, setSpend] = useState(0);
  const [fleet, setFleet] = useState<GpuBenchmarkRun[]>([]);
  const [projectSpend, setProjectSpend] = useState<ProjectSpendSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    callBackend<{
      config: GpuConfig;
      sprintSpendUsd: number;
      recentFleetRuns?: GpuBenchmarkRun[];
      projectSpend?: ProjectSpendSummary[];
    }>('getAdminConfig').then((res) => {
      setConfig(res.config);
      setSpend(res.sprintSpendUsd);
      setFleet(res.recentFleetRuns || []);
      setProjectSpend(res.projectSpend || []);
    });
  }, []);

  if (!config) {
    return (
      <div className="fg-panel" style={{ padding: 16, color: 'var(--text-secondary)' }}>
        Loading FrameGate Compute &amp; FinOps control plane...
      </div>
    );
  }

  const billingMode: BillingMode =
    config.billingMode || (config.mode === 'gcp' ? 'byoc' : 'sandbox');
  const budgetCap = Math.max(1, config.sprintBudgetUsd || 150);
  const spendPct = Math.min(100, (spend / budgetCap) * 100);

  const selectBillingMode = (nextMode: BillingMode) => {
    setConfig({
      ...config,
      billingMode: nextMode,
      mode: nextMode === 'byoc' ? 'gcp' : 'sandbox',
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await callBackend<{ config: GpuConfig }>('saveAdminConfig', {
        config,
        serviceAccountJson: saJson,
      });
      setConfig(res.config);
      setSaJson('');
      setBanner({
        ok: true,
        text: 'Saved Compute, FinOps guardrails, and encrypted credentials in Forge KVS.',
      });
    } catch (err) {
      setBanner({ ok: false, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyCloud = async () => {
    setVerifying(true);
    setBanner(null);
    try {
      const res = await callBackend<{ ok: boolean; message: string }>('verifyCloudConnection', {
        gcpProjectId: config.gcpProjectId,
        gcpZone: config.gcpZone,
        gpuType: config.gpuType,
        serviceAccountJson: saJson,
      });
      setBanner({ ok: res.ok, text: res.message });
    } catch (err) {
      setBanner({ ok: false, text: (err as Error).message });
    } finally {
      setVerifying(false);
    }
  };

  const handleResetSpend = async () => {
    const res = await callBackend<{ sprintSpendUsd: number; projectSpend: ProjectSpendSummary[] }>(
      'resetBillingCycle'
    );
    setSpend(res.sprintSpendUsd);
    setProjectSpend(res.projectSpend || []);
    setBanner({ ok: true, text: 'Workspace GPU billing cycle counter reset to $0.00.' });
  };

  const handleTerminateVm = async (run: GpuBenchmarkRun) => {
    const res = await callBackend<{ recentFleetRuns?: GpuBenchmarkRun[] }>('stopGpuInstance', {
      issueKey: run.issueKey,
      runId: run.runId,
    });
    if (res.recentFleetRuns) {
      setFleet(res.recentFleetRuns);
    }
  };

  return (
    <div className="fg-root">
      <div className="fg-panel">
        <div className="fg-topbar">
          <div className="fg-brand">
            <FrameGateMark />
            <div>
              <div className="fg-title">FrameGate Compute, FinOps &amp; Resource Governance</div>
              <div className="fg-subtitle">
                BYOC Spot GPU orchestration · Hypervisor TTL auto-delete · Per-project cost caps
              </div>
            </div>
          </div>
          <div className="fg-cluster">
            <span className="fg-pill mono">
              Cycle Spend: ${spend.toFixed(3)} / ${budgetCap.toFixed(2)}
            </span>
            <span className={billingMode === 'byoc' ? 'fg-pill fg-pill-pass' : 'fg-pill fg-pill-accent'}>
              {billingMode === 'byoc'
                ? 'BYOC · Customer Cloud'
                : billingMode === 'managed'
                  ? 'Managed GPU Pool'
                  : 'Evaluation Sandbox ($0)'}
            </span>
          </div>
        </div>

        <div className="fg-tabs">
          <button
            type="button"
            className={`fg-tab ${tab === 'finops' ? 'fg-tab-active' : ''}`}
            onClick={() => setTab('finops')}
          >
            Compute, Billing &amp; Guardrails
          </button>
          <button
            type="button"
            className={`fg-tab ${tab === 'devsetup' ? 'fg-tab-active' : ''}`}
            onClick={() => setTab('devsetup')}
          >
            Developer &amp; Repo Setup (.framegate.yml)
          </button>
        </div>

        {banner && (
          <div
            style={{
              margin: '12px 14px 0',
              padding: '8px 12px',
              borderRadius: 6,
              fontSize: 12,
              border: `1px solid ${banner.ok ? 'var(--pass-border)' : 'var(--fail-border)'}`,
              background: banner.ok ? 'var(--pass-bg)' : 'var(--fail-bg)',
              color: banner.ok ? 'var(--pass-fg)' : 'var(--fail-fg)',
            }}
          >
            {banner.text}
          </div>
        )}

        {tab === 'devsetup' ? (
          <DeveloperSetupGuide />
        ) : (
          <form
            onSubmit={handleSave}
            style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            {/* 1. Billing & Compute Model */}
            <div>
              <div className="fg-field-label" style={{ marginBottom: 6 }}>
                1. Compute &amp; Billing Architecture
              </div>
              <div className="fg-grid-3">
                <button
                  type="button"
                  className={`fg-mode-card ${billingMode === 'byoc' ? 'fg-mode-card-active' : ''}`}
                  onClick={() => selectBillingMode('byoc')}
                >
                  <div className="fg-row" style={{ width: '100%' }}>
                    <strong style={{ fontSize: 12.5 }}>BYOC · Customer Cloud</strong>
                    <span className="fg-pill fg-pill-pass">0% Markup</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Spawns Spot L4/T4 VMs in your own GCP account (~$0.24/hr). Source code &amp;
                    renders stay inside your VPC and GCS bucket.
                  </span>
                </button>

                <button
                  type="button"
                  className={`fg-mode-card ${billingMode === 'sandbox' ? 'fg-mode-card-active' : ''}`}
                  onClick={() => selectBillingMode('sandbox')}
                >
                  <div className="fg-row" style={{ width: '100%' }}>
                    <strong style={{ fontSize: 12.5 }}>Evaluation Sandbox</strong>
                    <span className="fg-pill">$0.00 / mo</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Zero cloud credentials required. Executes deterministic polymorphic render,
                    simulation video, and CUDA benchmarks for Day-0 evaluation.
                  </span>
                </button>

                <button
                  type="button"
                  className={`fg-mode-card ${billingMode === 'managed' ? 'fg-mode-card-active' : ''}`}
                  onClick={() => selectBillingMode('managed')}
                >
                  <div className="fg-row" style={{ width: '100%' }}>
                    <strong style={{ fontSize: 12.5 }}>Managed GPU Credits</strong>
                    <span className="fg-pill">Prepaid Pool</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    For teams without cloud GPU quotas. Consumes prepaid Spot GPU minutes governed
                    by workspace hard caps below.
                  </span>
                </button>
              </div>
            </div>

            {/* 2. FinOps Budget & Zero-Zombie Resource Guardrails */}
            <div className="fg-grid-2">
              <div className="fg-panel" style={{ padding: 12 }}>
                <div className="fg-row" style={{ marginBottom: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>FinOps Cycle Budget &amp; Cost Caps</strong>
                  <span className="fg-pill fg-pill-pass mono">Spot ~71% savings</span>
                </div>

                <div style={{ marginBottom: 10 }}>
                  <div className="fg-row" style={{ fontSize: 11.5, marginBottom: 4 }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Current Cycle GPU Spend</span>
                    <span className="mono">
                      ${spend.toFixed(3)} / ${budgetCap.toFixed(2)} ({spendPct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="fg-progress-track">
                    <div
                      className="fg-progress-fill"
                      style={{
                        width: `${spendPct}%`,
                        background: spendPct >= 90 ? 'var(--fail-fg)' : 'var(--accent)',
                      }}
                    />
                  </div>
                </div>

                <div className="fg-grid-2" style={{ marginBottom: 8 }}>
                  <div>
                    <label className="fg-field-label">Cycle Budget Cap (USD)</label>
                    <input
                      type="number"
                      min={5}
                      step={5}
                      className="fg-input mono"
                      value={config.sprintBudgetUsd}
                      onChange={(e) =>
                        setConfig({ ...config, sprintBudgetUsd: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="fg-field-label">Max Cost Per Run (USD)</label>
                    <input
                      type="number"
                      min={0.05}
                      step={0.05}
                      className="fg-input mono"
                      value={config.maxCostPerRunUsd ?? 0.35}
                      onChange={(e) =>
                        setConfig({ ...config, maxCostPerRunUsd: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>

                <div className="fg-row" style={{ marginTop: 6 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={config.hardCapStop !== false}
                      onChange={(e) => setConfig({ ...config, hardCapStop: e.target.checked })}
                    />
                    Hard Cap: Block new VM launches at 100% budget
                  </label>
                  <button
                    type="button"
                    className="fg-btn fg-btn-ghost"
                    onClick={handleResetSpend}
                  >
                    Reset Cycle
                  </button>
                </div>

                {projectSpend.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div className="fg-field-label">Spend Breakdown by Jira Project</div>
                    <table className="fg-table">
                      <thead>
                        <tr>
                          <th>Project</th>
                          <th>Runs</th>
                          <th>Spot Spend</th>
                        </tr>
                      </thead>
                      <tbody>
                        {projectSpend.map((ps) => (
                          <tr key={ps.projectKey}>
                            <td className="mono">{ps.projectKey}</td>
                            <td className="mono">{ps.runs}</td>
                            <td className="mono">${ps.spendUsd.toFixed(3)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="fg-panel" style={{ padding: 12 }}>
                <div className="fg-row" style={{ marginBottom: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>Zero-Zombie Hardware Guardrails</strong>
                  <span className="fg-pill mono">maxRunDuration: DELETE</span>
                </div>

                <div className="fg-grid-2" style={{ marginBottom: 8 }}>
                  <div>
                    <label className="fg-field-label">Hard VM TTL (Minutes)</label>
                    <input
                      type="number"
                      min={2}
                      max={60}
                      className="fg-input mono"
                      value={config.defaultTtlMinutes}
                      onChange={(e) =>
                        setConfig({ ...config, defaultTtlMinutes: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="fg-field-label">Max Concurrent Spot GPUs</label>
                    <input
                      type="number"
                      min={1}
                      max={32}
                      className="fg-input mono"
                      value={config.maxConcurrentVms ?? 4}
                      onChange={(e) =>
                        setConfig({ ...config, maxConcurrentVms: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div>
                    <label className="fg-field-label">Default GPU Hardware Tier</label>
                    <select
                      className="fg-select"
                      value={config.gpuType}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          gpuType: e.target.value as 'nvidia-l4' | 'nvidia-tesla-t4',
                          machineType:
                            e.target.value === 'nvidia-l4' ? 'g2-standard-4' : 'n1-standard-4',
                        })
                      }
                    >
                      <option value="nvidia-l4">NVIDIA L4 · 24 GB VRAM (~$0.24/hr Spot)</option>
                      <option value="nvidia-tesla-t4">NVIDIA T4 · 16 GB VRAM (~$0.11/hr Spot)</option>
                    </select>
                  </div>
                  <div>
                    <label className="fg-field-label">Artifact Retention (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={90}
                      className="fg-input mono"
                      value={config.artifactRetentionDays ?? 14}
                      onChange={(e) =>
                        setConfig({ ...config, artifactRetentionDays: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={config.requireApprovalForA100 !== false}
                    onChange={(e) =>
                      setConfig({ ...config, requireApprovalForA100: e.target.checked })
                    }
                  />
                  Require Engineering Lead approval for A100 / multi-GPU profiles
                </label>
              </div>
            </div>

            {/* 3. BYOC Cloud Credentials & Bitbucket HMAC Bridge */}
            <div className="fg-panel" style={{ padding: 12 }}>
              <div className="fg-row" style={{ marginBottom: 8 }}>
                <strong style={{ fontSize: 12.5 }}>
                  BYOC Cloud Target &amp; Bitbucket HMAC Bridge
                </strong>
                <span className="fg-pill mono">
                  GCP Secret: {config.hasServiceAccountSecret ? 'Stored (Encrypted)' : 'Not Set'}
                </span>
              </div>

              <div className="fg-grid-3" style={{ marginBottom: 8 }}>
                <div>
                  <label className="fg-field-label">GCP Project ID</label>
                  <input
                    className="fg-input mono"
                    placeholder="eng-gpu-verify-prod"
                    value={config.gcpProjectId}
                    onChange={(e) => setConfig({ ...config, gcpProjectId: e.target.value })}
                  />
                </div>
                <div>
                  <label className="fg-field-label">Compute Zone</label>
                  <input
                    className="fg-input mono"
                    placeholder="us-central1-a"
                    value={config.gcpZone}
                    onChange={(e) => setConfig({ ...config, gcpZone: e.target.value })}
                  />
                </div>
                <div>
                  <label className="fg-field-label">GCS Artifact Lifecycle Bucket</label>
                  <input
                    className="fg-input mono"
                    placeholder="gs://framegate-ephemeral-artifacts"
                    value={config.gcsBucket || ''}
                    onChange={(e) => setConfig({ ...config, gcsBucket: e.target.value })}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 8 }}>
                <label className="fg-field-label">
                  GCP Service Account JSON (Write-only · Stored via Forge kvs.setSecret)
                </label>
                <textarea
                  rows={2}
                  className="fg-textarea mono"
                  placeholder='{"type":"service_account","project_id":"...","client_email":"..."}'
                  value={saJson}
                  onChange={(e) => setSaJson(e.target.value)}
                />
              </div>

              <div className="fg-grid-2" style={{ marginBottom: 10 }}>
                <div>
                  <label className="fg-field-label">
                    FRAMEGATE_JIRA_WEBTRIGGER_URL (Bitbucket Repo Variable)
                  </label>
                  <input className="fg-input mono" readOnly value={config.webtriggerUrl || ''} />
                </div>
                <div>
                  <label className="fg-field-label">
                    FRAMEGATE_HMAC_SECRET (Shared Callback &amp; PR Check Secret)
                  </label>
                  <input className="fg-input mono" readOnly value={config.callbackSecret || ''} />
                </div>
              </div>

              <div className="fg-cluster">
                <button type="submit" className="fg-btn fg-btn-primary" disabled={saving}>
                  {saving ? 'Saving Policy...' : 'Save Compute & FinOps Policy'}
                </button>
                <button
                  type="button"
                  className="fg-btn"
                  disabled={verifying}
                  onClick={handleVerifyCloud}
                >
                  {verifying ? 'Checking IAM...' : 'Verify IAM & GPU Quota'}
                </button>
              </div>
            </div>

            {/* 4. Live Ephemeral Spot GPU Fleet */}
            <div className="fg-panel">
              <div className="fg-topbar">
                <strong style={{ fontSize: 12.5 }}>Recent Ephemeral Spot GPU Fleet</strong>
                <span className="fg-subtitle">
                  Every VM boots with hypervisor maxRunDuration + autoDelete scratch disk
                </span>
              </div>
              {fleet.length === 0 ? (
                <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted)' }}>
                  No ephemeral GPU instances spawned in this cycle yet.
                </div>
              ) : (
                <table className="fg-table">
                  <thead>
                    <tr>
                      <th>Instance</th>
                      <th>Issue / Ref</th>
                      <th>Hardware</th>
                      <th>Duration &amp; Cost</th>
                      <th>Lifecycle</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fleet.slice(0, 8).map((item) => (
                      <tr key={item.runId}>
                        <td className="mono">{item.vmInstanceName || item.runId}</td>
                        <td className="mono">
                          {item.issueKey} · {item.buildId}
                        </td>
                        <td>{item.gpuModel}</td>
                        <td className="mono">
                          {item.durationSec}s · ${item.estimatedCostUsd.toFixed(3)}
                        </td>
                        <td>
                          <span
                            className={
                              item.vmTerminated ? 'fg-pill fg-pill-pass' : 'fg-pill fg-pill-warn'
                            }
                          >
                            {item.vmTerminated ? 'AUTO-DELETED' : 'RUNNING'}
                          </span>
                        </td>
                        <td>
                          {!item.vmTerminated ? (
                            <button
                              type="button"
                              className="fg-btn fg-btn-danger"
                              style={{ padding: '3px 8px', fontSize: 11 }}
                              onClick={() => handleTerminateVm(item)}
                            >
                              Force Terminate
                            </button>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Reclaimed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function ConfluenceMacroView() {
  const [data, setData] = useState<{
    pageTitle: string;
    issueKey: string;
    issueSummary: string;
    sceneName: string;
    sla: PerformanceSla;
    runs: GpuBenchmarkRun[];
  } | null>(null);
  const [issueInput, setIssueInput] = useState('');
  const [busy, setBusy] = useState(false);

  const loadMacro = async (override?: string) => {
    setBusy(true);
    try {
      const res = await callBackend<{
        pageTitle: string;
        issueKey: string;
        issueSummary: string;
        sceneName: string;
        sla: PerformanceSla;
        runs: GpuBenchmarkRun[];
      }>('getConfluenceMacroData', override ? { issueKeyOverride: override } : {});
      setData(res);
      setIssueInput(res.issueKey);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    loadMacro();
  }, []);

  if (!data) {
    return (
      <div className="fg-panel" style={{ padding: 14, color: 'var(--text-secondary)' }}>
        Loading Confluence GPU SLA gate...
      </div>
    );
  }

  const latest = data.runs[0];

  const handleTrigger = async () => {
    setBusy(true);
    try {
      await callBackend('triggerGpuRun', {
        issueKey: issueInput || data.issueKey,
        originSurface: 'confluence',
        intent: `Verify ${issueInput || data.issueKey} against Confluence SLA "${data.pageTitle}" on Spot L4 GPU`,
      });
      await loadMacro(issueInput || data.issueKey);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fg-panel">
      <div className="fg-topbar">
        <div className="fg-brand">
          <FrameGateMark />
          <div>
            <div className="fg-title">FrameGate Live GPU Quality SLA</div>
            <div className="fg-subtitle">
              Parsed from Confluence spec &ldquo;{data.pageTitle}&rdquo; · Linked Jira:{' '}
              <span className="mono">{data.issueKey}</span>
            </div>
          </div>
        </div>
        {!latest ? (
          <span className="fg-pill">UNVERIFIED</span>
        ) : latest.status === 'SHIP' ? (
          <span className="fg-pill fg-pill-pass">
            <span className="fg-dot" /> SHIP · SLA VERIFIED
          </span>
        ) : (
          <span className="fg-pill fg-pill-fail">
            <span className="fg-dot" /> BLOCKED · SLA VIOLATION
          </span>
        )}
      </div>

      <div className="fg-metrics-strip">
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Min Avg Frame Rate</div>
          <div className="fg-metric-value mono">&ge; {data.sla.minAvgFps} FPS</div>
          <div className="fg-metric-sub">{data.sla.resolution}</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Min 1% Low</div>
          <div className="fg-metric-value mono">&ge; {data.sla.minOnePercentLowFps} FPS</div>
          <div className="fg-metric-sub">Frame-time stability</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Max Decode Latency (p99)</div>
          <div className="fg-metric-value mono">&le; {data.sla.maxP99LatencyMs ?? 45} ms</div>
          <div className="fg-metric-sub">CUDA / inference workloads</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Max GPU Memory</div>
          <div className="fg-metric-value mono">&le; {data.sla.maxVramGb.toFixed(1)} GB</div>
          <div className="fg-metric-sub">{data.sla.targetGpu}</div>
        </div>
      </div>

      <div className="fg-footer">
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {latest
            ? latest.summary
            : `No Cloud GPU verification has been executed for ${data.issueKey} yet.`}
        </div>
        <div className="fg-row">
          <div className="fg-cluster">
            <input
              className="fg-input mono"
              style={{ width: 120, padding: '5px 8px' }}
              value={issueInput}
              onChange={(e) => setIssueInput(e.target.value.toUpperCase())}
              placeholder="ENG-142"
            />
            <button
              type="button"
              className="fg-btn"
              disabled={busy}
              onClick={() => loadMacro(issueInput)}
            >
              Sync Issue
            </button>
          </div>
          <button
            type="button"
            className="fg-btn fg-btn-primary"
            disabled={busy}
            onClick={handleTrigger}
          >
            {busy ? 'Running Spot GPU...' : 'Verify on Spot GPU'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [moduleKey, setModuleKey] = useState<string>('framegate-issue-panel');
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [issueKey, setIssueKey] = useState('ENG-142');
  const [sceneName, setSceneName] = useState('harbor_dock_pbr');
  const [sla, setSla] = useState<PerformanceSla | null>(null);
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [sprintSpendUsd, setSprintSpendUsd] = useState(0);
  const [runs, setRuns] = useState<GpuBenchmarkRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');

  const [intentText, setIntentText] = useState(SCENARIO_PRESETS[0].intent);
  const [refInput, setRefInput] = useState(SCENARIO_PRESETS[0].ref);
  const [previewPlan, setPreviewPlan] = useState<GpuExecutionPlan | null>(null);
  const [openDrawer, setOpenDrawer] = useState<'none' | 'plan' | 'setup' | 'defect'>('none');

  // Polymorphic interactive controls
  const [splitPct, setSplitPct] = useState(52);
  const [videoTimeSec, setVideoTimeSec] = useState(4.2);
  const [videoPlaying, setVideoPlaying] = useState(false);

  // Defect sub-task form
  const [defectCoords, setDefectCoords] = useState('00:04.2 · sector-b2');
  const [defectNote, setDefectNote] = useState(
    'NaN specular water shader / frame-time spike exceeding Confluence SLA'
  );
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    try {
      view.theme.enable();
    } catch {
      // ignore outside Atlassian host frame
    }

    (async () => {
      try {
        const ctx = await view.getContext();
        if (ctx?.moduleKey) {
          setModuleKey(ctx.moduleKey);
        }
        if (
          ctx?.moduleKey === 'framegate-admin-page' ||
          ctx?.moduleKey === 'framegate-confluence-macro'
        ) {
          setLoading(false);
          return;
        }

        const data = await callBackend<{
          issueKey: string;
          sceneName: string;
          sla: PerformanceSla;
          config: GpuConfig;
          sprintSpendUsd: number;
          runs: GpuBenchmarkRun[];
        }>('getIssueDashboard', {});
        setIssueKey(data.issueKey);
        setSceneName(data.sceneName);
        setSla(data.sla);
        setConfig(data.config);
        setSprintSpendUsd(data.sprintSpendUsd || 0);
        setRuns(data.runs || []);
        if (data.runs?.[0]) {
          setSelectedRunId(data.runs[0].runId);
        }
      } catch (err) {
        setStatusNotice({ ok: false, text: (err as Error).message });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Video walkthrough playback timer
  useEffect(() => {
    if (!videoPlaying) return;
    const id = window.setInterval(() => {
      setVideoTimeSec((prev) => {
        const next = Number((prev + 0.2).toFixed(1));
        return next > 8.0 ? 0.0 : next;
      });
    }, 200);
    return () => window.clearInterval(id);
  }, [videoPlaying]);

  if (loading) {
    return (
      <div className="fg-panel" style={{ padding: 16, color: 'var(--text-secondary)' }}>
        Initializing FrameGate Cloud GPU Agent...
      </div>
    );
  }

  if (moduleKey === 'framegate-admin-page') {
    return <AdminControlPlaneView />;
  }

  if (moduleKey === 'framegate-confluence-macro') {
    return <ConfluenceMacroView />;
  }

  const currentRun = runs.find((r) => r.runId === selectedRunId) || runs[0] || null;
  const activePlan = previewPlan || currentRun?.plan || null;
  const currentWorkload: WorkloadKind = currentRun?.plan?.workloadKind || '3d-scene-benchmark';

  // Estimate pre-flight cost based on intent keywords
  const lowerIntent = intentText.toLowerCase();
  const estPreFlight = /\b(video|walkthrough|flythrough|lidar|amr|wideo|nagraj|film)\b/.test(
    lowerIntent
  )
    ? '$0.015'
    : /\b(cuda|vllm|awq|pytorch|tflops|latency|policz|oblicz)\b/.test(lowerIntent)
      ? '$0.012'
      : '$0.011';

  const handleTogglePlanDrawer = async () => {
    if (openDrawer === 'plan') {
      setOpenDrawer('none');
      return;
    }
    setOpenDrawer('plan');
    try {
      const res = await callBackend<{ plan: GpuExecutionPlan }>('previewIntentPlan', {
        issueKey,
        buildId: refInput,
        intent: intentText,
      });
      setPreviewPlan(res.plan);
    } catch {
      // keep existing plan if offline
    }
  };

  const handleRunOnGpu = async () => {
    setRunning(true);
    setStatusNotice(null);
    try {
      const res = await callBackend<{
        run: GpuBenchmarkRun;
        runs: GpuBenchmarkRun[];
        sprintSpendUsd: number;
      }>('triggerGpuRun', {
        issueKey,
        buildId: refInput,
        intent: intentText,
        originSurface: 'jira',
        postComment: true,
      });
      setRuns(res.runs);
      setSelectedRunId(res.run.runId);
      setSprintSpendUsd(res.sprintSpendUsd);
      setPreviewPlan(null);
      if (openDrawer === 'plan') setOpenDrawer('none');
      if (res.run.videoEvents?.[1]) {
        setVideoTimeSec(res.run.videoEvents[1].timeSec);
      }
    } catch (err) {
      setStatusNotice({ ok: false, text: (err as Error).message });
    } finally {
      setRunning(false);
    }
  };

  const handleClearHistory = async () => {
    await callBackend('clearIssueRuns', { issueKey });
    setRuns([]);
    setSelectedRunId('');
    setStatusNotice(null);
  };

  const handleFileDefect = async () => {
    if (!currentRun) return;
    setStatusNotice(null);
    try {
      const res = await callBackend<{ createdKey: string; summary: string }>('capturePlaytestBug', {
        issueKey,
        buildId: currentRun.buildId,
        sceneName: currentRun.sceneName,
        coordinates: defectCoords,
        observedFps: Math.round(currentRun.avgFps || 0),
        note: defectNote,
      });
      setOpenDrawer('none');
      setStatusNotice({
        ok: true,
        text: `Created Jira sub-task ${res.createdKey}: ${res.summary}`,
      });
    } catch (err) {
      setStatusNotice({ ok: false, text: (err as Error).message });
    }
  };

  // Visual diff image assignment:
  // On regression (BLOCK): baseline clean left vs candidate broken NaN shader right.
  // On pass (SHIP): previous broken ref left vs verified clean candidate right.
  const leftRenderSrc =
    currentRun?.status === 'BLOCK' ? './renders/harbor-clean.jpg' : './renders/harbor-broken.jpg';
  const rightRenderSrc =
    currentRun?.status === 'BLOCK' ? './renders/harbor-broken.jpg' : './renders/harbor-clean.jpg';
  const leftRenderLabel =
    currentRun?.status === 'BLOCK' ? 'BASELINE · main' : 'PREVIOUS · regression ref';
  const rightRenderLabel =
    currentRun?.status === 'BLOCK'
      ? `CANDIDATE · ${currentRun.buildId} (NaN Shader)`
      : `CANDIDATE · ${currentRun?.buildId || 'fix/water-ssr'} (Verified)`;

  // Video walkthrough instantaneous telemetry around 4.2s spike
  const isNearSpike = Math.abs(videoTimeSec - 4.2) <= 0.55;
  const instantFrameMs = isNearSpike ? 29.8 : 15.6;

  // CUDA compute percentile numbers
  const p50 = Number(currentRun?.computeResults?.p50LatencyMs ?? 12.4);
  const p90 = Number(currentRun?.computeResults?.p90LatencyMs ?? 21.8);
  const p95 = Number(currentRun?.computeResults?.p95LatencyMs ?? 26.1);
  const p99 = Number(currentRun?.computeResults?.p99LatencyMs ?? 31.2);
  const maxP99Sla = sla?.maxP99LatencyMs ?? 45.0;

  return (
    <div className="fg-root">
      <div className="fg-panel">
        {/* Top Header */}
        <div className="fg-topbar">
          <div className="fg-brand">
            <FrameGateMark />
            <div>
              <div className="fg-title">FrameGate Cloud GPU Verification</div>
              <div className="fg-subtitle">
                SLA: &ge;{sla?.minAvgFps ?? 60} FPS · &le;{maxP99Sla}ms p99 · &le;
                {(sla?.maxVramGb ?? 6.0).toFixed(1)} GB VRAM
              </div>
            </div>
          </div>

          <div className="fg-cluster">
            <span className="fg-pill mono">
              {config?.mode === 'gcp' ? 'BYOC Spot GPU' : 'Sandbox'} · Cycle $
              {sprintSpendUsd.toFixed(3)}/${(config?.sprintBudgetUsd ?? 150).toFixed(0)}
            </span>

            {runs.length > 0 && (
              <>
                <select
                  className="fg-select mono"
                  style={{ width: 'auto', padding: '3px 8px', fontSize: 11 }}
                  value={currentRun?.runId || ''}
                  onChange={(e) => setSelectedRunId(e.target.value)}
                >
                  {runs.map((r) => (
                    <option key={r.runId} value={r.runId}>
                      {r.buildId} · {r.status} ({r.plan?.workloadKind || 'render'})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="fg-btn fg-btn-ghost"
                  style={{ fontSize: 11 }}
                  onClick={handleClearHistory}
                  title="Clear issue run history"
                >
                  Reset
                </button>
              </>
            )}

            {currentRun && (
              <span
                className={
                  currentRun.status === 'SHIP'
                    ? 'fg-pill fg-pill-pass'
                    : currentRun.status === 'BLOCK'
                      ? 'fg-pill fg-pill-fail'
                      : 'fg-pill fg-pill-warn'
                }
              >
                <span className="fg-dot" />
                {currentRun.status === 'SHIP'
                  ? 'SHIP'
                  : currentRun.status === 'BLOCK'
                    ? 'BLOCKED'
                    : 'RUNNING'}
              </span>
            )}
          </div>
        </div>

        {/* Natural Language Intent Composer */}
        <div className="fg-composer">
          <div className="fg-row">
            <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Verification Intent (English or Polish)
            </span>
            <div className="fg-cluster">
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Ref / Branch:</span>
              <input
                className="fg-input mono"
                style={{ width: 145, padding: '3px 7px', fontSize: 11.5 }}
                value={refInput}
                onChange={(e) => setRefInput(e.target.value)}
                placeholder="fix/water-ssr"
              />
            </div>
          </div>

          <textarea
            rows={2}
            className="fg-textarea"
            value={intentText}
            onChange={(e) => setIntentText(e.target.value)}
            placeholder="Describe what to package, execute on Spot GPU, and verify (e.g. Before/After render diff, headless simulation video, or CUDA/vLLM latency benchmark)..."
          />

          <div className="fg-cluster">
            {SCENARIO_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="fg-chip"
                onClick={() => {
                  setIntentText(preset.intent);
                  setRefInput(preset.ref);
                  setPreviewPlan(null);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="fg-row" style={{ marginTop: 2 }}>
            <div className="fg-cluster">
              <button
                type="button"
                className="fg-btn fg-btn-primary"
                disabled={running}
                onClick={handleRunOnGpu}
              >
                {running ? 'Provisioning Spot GPU...' : 'Run on Cloud GPU'}
              </button>
              <span className="fg-pill mono">
                Spot {(config?.gpuType || 'nvidia-l4').replace('nvidia-', '').toUpperCase()} · TTL{' '}
                {config?.defaultTtlMinutes ?? 10}m · est. {estPreFlight}
              </span>
            </div>

            <div className="fg-cluster">
              <button type="button" className="fg-btn fg-btn-ghost" onClick={handleTogglePlanDrawer}>
                {openDrawer === 'plan' ? 'Hide plan' : 'Execution plan'}
              </button>
              <button
                type="button"
                className="fg-btn fg-btn-ghost"
                onClick={() => setOpenDrawer(openDrawer === 'setup' ? 'none' : 'setup')}
              >
                {openDrawer === 'setup' ? 'Hide setup' : 'Dev setup (.framegate.yml)'}
              </button>
            </div>
          </div>
        </div>

        {/* Optional Execution Plan Drawer */}
        {openDrawer === 'plan' && activePlan && (
          <div className="fg-drawer">
            <div className="fg-row" style={{ marginBottom: 6 }}>
              <strong>Synthesized Execution Plan ({activePlan.workloadKind})</strong>
              <span className="fg-pill mono">
                TTL {activePlan.ttlSeconds ?? 600}s · est. $
                {(activePlan.estimatedCostUsd ?? 0.012).toFixed(3)}
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 8,
                marginBottom: 8,
              }}
            >
              <div>
                <div className="fg-metric-label">Container &amp; Runtime</div>
                <div className="mono" style={{ fontSize: 11.5 }}>
                  {activePlan.packaging.detectedRuntime}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {activePlan.packaging.containerImage}
                </div>
              </div>
              <div>
                <div className="fg-metric-label">Acceptance Criteria &amp; Surface Routing</div>
                <div style={{ fontSize: 11.5 }}>{activePlan.acceptanceCriteria.join(' · ')}</div>
              </div>
            </div>
            <pre className="fg-console mono">{activePlan.packaging.entrypointCommand}</pre>
          </div>
        )}

        {/* Optional Dev Setup Drawer */}
        {openDrawer === 'setup' && (
          <div className="fg-drawer">
            <div className="fg-row" style={{ marginBottom: 6 }}>
              <strong>Zero-Friction Repo Resolution &amp; .framegate.yml</strong>
              <span className="fg-pill">Auto-linked via Jira Development / Bitbucket PR</span>
            </div>
            <p style={{ margin: '0 0 8px', color: 'var(--text-secondary)' }}>
              Developers write plain-language intents on the issue or PR. FrameGate resolves the
              branch automatically and maps the intent onto whitelisted profiles in{' '}
              <code className="mono">.framegate.yml</code> (or auto-discovers{' '}
              <code className="mono">Dockerfile.gpu</code> / <code className="mono">bench_*.py</code>
              ).
            </p>
            <pre className="fg-console mono">{FRAMEGATE_YAML_SNIPPET}</pre>
          </div>
        )}

        {statusNotice && (
          <div
            style={{
              margin: '8px 14px',
              padding: '8px 12px',
              borderRadius: 6,
              fontSize: 12,
              border: `1px solid ${statusNotice.ok ? 'var(--pass-border)' : 'var(--fail-border)'}`,
              background: statusNotice.ok ? 'var(--pass-bg)' : 'var(--fail-bg)',
              color: statusNotice.ok ? 'var(--pass-fg)' : 'var(--fail-fg)',
            }}
          >
            {statusNotice.text}
          </div>
        )}

        {/* Clean Empty State vs Polymorphic Evidence View */}
        {!currentRun ? (
          <div className="fg-empty">
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth="1.6"
            >
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M8 20h8M12 16v4" />
            </svg>
            <strong style={{ fontSize: 13 }}>
              No GPU verification runs on {issueKey} yet
            </strong>
            <span style={{ maxWidth: 490, fontSize: 12, color: 'var(--text-muted)' }}>
              Select one of the starter scenarios above or type any verification intent. FrameGate
              packages the target branch onto an ephemeral Spot GPU, collects render diffs,
              walkthrough video, or CUDA latency metrics, and auto-deletes the VM immediately.
            </span>
          </div>
        ) : (
          <>
            {/* Compact 4-Step Agent Execution Trace */}
            <div className="fg-trace">
              <span className="fg-trace-step">
                <strong>1. Intent</strong>
                <span className="mono">{currentWorkload}</span>
              </span>
              <span className="fg-trace-sep">&rarr;</span>
              <span className="fg-trace-step">
                <strong>2. Package</strong>
                <span className="mono">{currentRun.buildId}</span>
              </span>
              <span className="fg-trace-sep">&rarr;</span>
              <span className="fg-trace-step">
                <strong>3. Spot GPU</strong>
                <span className="mono">
                  {currentRun.durationSec}s · ${currentRun.estimatedCostUsd.toFixed(3)} ·{' '}
                  {currentRun.vmTerminated ? 'VM Deleted' : 'Active'}
                </span>
              </span>
              <span className="fg-trace-sep">&rarr;</span>
              <span className="fg-trace-step">
                <strong>4. Verdict</strong>
                <span className="mono">{currentRun.status}</span>
              </span>
            </div>

            {/* POLYMORPHIC VIEW A: CUDA / ML Compute Benchmark */}
            {currentWorkload === 'cuda-compute' ? (
              <>
                <div className="fg-metrics-strip">
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Token Throughput</div>
                    <div className="fg-metric-value mono">
                      {String(currentRun.computeResults?.throughput || '1,482 tok/s')}
                    </div>
                    <div className="fg-metric-sub">FP16 / INT4 AWQ</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">p99 Decode Latency</div>
                    <div
                      className="fg-metric-value mono"
                      style={{
                        color: p99 > maxP99Sla ? 'var(--fail-fg)' : 'var(--pass-fg)',
                      }}
                    >
                      {p99.toFixed(1)} ms
                    </div>
                    <div className="fg-metric-sub">SLA &le; {maxP99Sla.toFixed(1)} ms</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Tensor Core Compute</div>
                    <div className="fg-metric-value mono">
                      {String(currentRun.computeResults?.fp16Tflops ?? '119.6')} TFLOPS
                    </div>
                    <div className="fg-metric-sub">{currentRun.gpuModel}</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Peak Allocated VRAM</div>
                    <div
                      className="fg-metric-value mono"
                      style={{
                        color:
                          currentRun.peakVramGb > (sla?.maxVramGb ?? 6.0)
                            ? 'var(--fail-fg)'
                            : undefined,
                      }}
                    >
                      {currentRun.peakVramGb.toFixed(1)} GB
                    </div>
                    <div className="fg-metric-sub">
                      Ceiling &le; {(sla?.maxVramGb ?? 6.0).toFixed(1)} GB
                    </div>
                  </div>
                </div>

                <div className="fg-viewport-wrap">
                  <div className="fg-bars">
                    <div className="fg-row" style={{ fontSize: 11.5, marginBottom: 2 }}>
                      <strong>Decode Latency Percentiles (1,024 requests)</strong>
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>
                        SLA ceiling: {maxP99Sla.toFixed(1)} ms
                      </span>
                    </div>
                    {[
                      { label: 'p50', val: p50 },
                      { label: 'p90', val: p90 },
                      { label: 'p95', val: p95 },
                      { label: 'p99', val: p99 },
                    ].map((row) => {
                      const pct = Math.min(100, (row.val / 75) * 100);
                      const over = row.val > maxP99Sla;
                      return (
                        <div key={row.label} className="fg-bar-row">
                          <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                            {row.label}
                          </span>
                          <div className="fg-bar-track">
                            <div
                              className="fg-bar-fill"
                              style={{
                                width: `${pct}%`,
                                background: over ? 'var(--fail-fg)' : 'var(--accent)',
                              }}
                            />
                          </div>
                          <span
                            className="mono"
                            style={{
                              textAlign: 'right',
                              color: over ? 'var(--fail-fg)' : 'var(--text-primary)',
                            }}
                          >
                            {row.val.toFixed(1)} ms
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <pre className="fg-console mono">
                    {(
                      currentRun.consoleLines || [
                        `$ ${currentRun.plan?.packaging.entrypointCommand || 'python3 bench_gpu_compute.py'}`,
                        `[benchmark] throughput=${currentRun.computeResults?.throughput || '1,482 tok/s'} p99=${p99.toFixed(1)}ms`,
                      ]
                    ).join('\n')}
                  </pre>
                </div>
              </>
            ) : currentWorkload === 'video-flythrough' ? (
              /* POLYMORPHIC VIEW B: Headless Simulation Video Walkthrough */
              <>
                <div className="fg-metrics-strip">
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Sustained Sim Rate</div>
                    <div className="fg-metric-value mono">{currentRun.avgFps.toFixed(1)} FPS</div>
                    <div className="fg-metric-sub">SLA &ge; {sla?.minAvgFps ?? 60} FPS</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">1% Low Rate</div>
                    <div className="fg-metric-value mono">
                      {currentRun.onePercentLowFps.toFixed(1)} FPS
                    </div>
                    <div className="fg-metric-sub">
                      SLA &ge; {sla?.minOnePercentLowFps ?? 45} FPS
                    </div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Peak Raycast Spike</div>
                    <div className="fg-metric-value mono" style={{ color: 'var(--warn-fg)' }}>
                      29.8 ms
                    </div>
                    <div className="fg-metric-sub">@ 00:04.2 sector-b2</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Peak GPU Memory</div>
                    <div className="fg-metric-value mono">
                      {currentRun.peakVramGb.toFixed(1)} GB
                    </div>
                    <div className="fg-metric-sub">NVENC 1080p60 capture</div>
                  </div>
                </div>

                <div className="fg-viewport-wrap">
                  <div className="fg-split-stage">
                    <img
                      src="./renders/sim-warehouse.jpg"
                      alt="Headless AMR Warehouse LiDAR Simulation"
                      className="fg-split-img"
                      style={{
                        transform: `scale(1.04) translateX(${((videoTimeSec - 4) * -1.4).toFixed(2)}%)`,
                        transition: 'transform 0.18s linear',
                      }}
                    />
                    <div className="fg-hud-tag mono" style={{ left: 10 }}>
                      SIM WALKTHROUGH · 00:0{videoTimeSec.toFixed(1)} / 00:08.0
                    </div>
                    <div
                      className="fg-hud-tag mono"
                      style={{
                        right: 10,
                        borderColor: isNearSpike
                          ? 'rgba(245, 205, 71, 0.7)'
                          : 'rgba(255,255,255,0.16)',
                        color: isNearSpike ? '#f5cd47' : '#e6edf3',
                      }}
                    >
                      Frame time: {instantFrameMs.toFixed(1)} ms{' '}
                      {isNearSpike ? '· LiDAR raycast spike' : '· Nominal'}
                    </div>
                  </div>

                  <div className="fg-row">
                    <button
                      type="button"
                      className="fg-btn"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => setVideoPlaying((p) => !p)}
                    >
                      {videoPlaying ? 'Pause' : 'Play 8.0s Capture'}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={8}
                      step={0.1}
                      value={videoTimeSec}
                      onChange={(e) => {
                        setVideoPlaying(false);
                        setVideoTimeSec(Number(e.target.value));
                      }}
                      style={{ flex: 1 }}
                    />
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      00:0{videoTimeSec.toFixed(1)}s
                    </span>
                  </div>

                  <div className="fg-cluster">
                    {(
                      currentRun.videoEvents || [
                        {
                          timeSec: 1.4,
                          label: 'Warmup OK',
                          frameTimeMs: 13.8,
                          severity: 'nominal' as const,
                        },
                        {
                          timeSec: 4.2,
                          label: 'LiDAR raycast spike',
                          frameTimeMs: 29.8,
                          severity: 'spike' as const,
                        },
                        {
                          timeSec: 6.8,
                          label: 'Obstacle clearance 0.42 m',
                          frameTimeMs: 15.6,
                          severity: 'nominal' as const,
                        },
                      ]
                    ).map((ev) => (
                      <button
                        key={`${ev.timeSec}-${ev.label}`}
                        type="button"
                        className="fg-chip mono"
                        onClick={() => {
                          setVideoPlaying(false);
                          setVideoTimeSec(ev.timeSec);
                          setDefectCoords(`00:0${ev.timeSec.toFixed(1)} · sim-warehouse`);
                          setDefectNote(`${ev.label} (${ev.frameTimeMs} ms frame time)`);
                        }}
                      >
                        00:0{ev.timeSec.toFixed(1)} · {ev.label} ({ev.frameTimeMs}ms)
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              /* POLYMORPHIC VIEW C: Pixel-Aligned Visual Render Diff (Default 3D / Shader Workload) */
              <>
                <div className="fg-metrics-strip">
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Pixel Diff (SSIM)</div>
                    <div
                      className="fg-metric-value mono"
                      style={{
                        color:
                          currentRun.status === 'BLOCK' ? 'var(--fail-fg)' : 'var(--pass-fg)',
                      }}
                    >
                      {(
                        currentRun.visualDiffPct ??
                        (currentRun.status === 'BLOCK' ? 34.8 : 0.14)
                      ).toFixed(2)}
                      %
                    </div>
                    <div className="fg-metric-sub">
                      {currentRun.status === 'BLOCK' ? 'NaN specular divergence' : '99.86% match'}
                    </div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Avg Frame Rate</div>
                    <div
                      className="fg-metric-value mono"
                      style={{
                        color:
                          currentRun.avgFps < (sla?.minAvgFps ?? 60)
                            ? 'var(--fail-fg)'
                            : 'var(--pass-fg)',
                      }}
                    >
                      {currentRun.avgFps.toFixed(1)} FPS
                    </div>
                    <div className="fg-metric-sub">SLA &ge; {sla?.minAvgFps ?? 60} FPS</div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">1% Low Frame Rate</div>
                    <div className="fg-metric-value mono">
                      {currentRun.onePercentLowFps.toFixed(1)} FPS
                    </div>
                    <div className="fg-metric-sub">
                      SLA &ge; {sla?.minOnePercentLowFps ?? 45} FPS
                    </div>
                  </div>
                  <div className="fg-metric-cell">
                    <div className="fg-metric-label">Peak GPU Memory</div>
                    <div
                      className="fg-metric-value mono"
                      style={{
                        color:
                          currentRun.peakVramGb > (sla?.maxVramGb ?? 6.0)
                            ? 'var(--fail-fg)'
                            : undefined,
                      }}
                    >
                      {currentRun.peakVramGb.toFixed(1)} GB
                    </div>
                    <div className="fg-metric-sub">
                      Ceiling &le; {(sla?.maxVramGb ?? 6.0).toFixed(1)} GB
                    </div>
                  </div>
                </div>

                <div className="fg-viewport-wrap">
                  <div className="fg-split-stage">
                    <img
                      src={rightRenderSrc}
                      alt="Candidate GPU Render"
                      className="fg-split-img"
                    />
                    <img
                      src={leftRenderSrc}
                      alt="Baseline Reference Render"
                      className="fg-split-img"
                      style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                    />
                    <div className="fg-split-divider" style={{ left: `${splitPct}%` }}>
                      <div className="fg-split-handle">&harr;</div>
                    </div>
                    <div className="fg-hud-tag mono" style={{ left: 10 }}>
                      {leftRenderLabel}
                    </div>
                    <div className="fg-hud-tag mono" style={{ right: 10 }}>
                      {rightRenderLabel}
                    </div>
                  </div>

                  <div className="fg-row">
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      Before / After Wipe Loupe ({sceneName} · 1920x1080 Vulkan)
                    </span>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={splitPct}
                      onChange={(e) => setSplitPct(Number(e.target.value))}
                      style={{ width: 200 }}
                    />
                  </div>
                </div>
              </>
            )}

            {/* Gate Verdict, Attached Evidence & 1-Click Defect Sub-task Footer */}
            <div className="fg-footer">
              <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                <strong>Gate Summary:</strong> {currentRun.summary}
              </div>

              {(currentRun.artifacts || []).some((a) => a.filename) && (
                <div className="fg-cluster">
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Issue Attachments:
                  </span>
                  {(currentRun.artifacts || [])
                    .filter((a) => a.filename)
                    .map((art, i) => (
                      <span key={`${art.filename}-${i}`} className="fg-pill mono">
                        {art.filename}
                        {art.jiraAttachmentId ? ` (#${art.jiraAttachmentId})` : ''}
                      </span>
                    ))}
                </div>
              )}

              <div className="fg-row">
                <div className="fg-cluster">
                  <span
                    className={
                      currentRun.status === 'SHIP' ? 'fg-pill fg-pill-pass' : 'fg-pill fg-pill-fail'
                    }
                  >
                    Jira Workflow Gate: {currentRun.status === 'SHIP' ? 'ALLOWED' : 'BLOCKED'}
                  </span>
                  <span className="fg-pill">Confluence SLA: Synced</span>
                  <span className="fg-pill">
                    Bitbucket Merge Check: {currentRun.status === 'SHIP' ? 'PASS' : 'BLOCKED'}
                  </span>
                </div>

                <button
                  type="button"
                  className="fg-btn"
                  onClick={() => setOpenDrawer(openDrawer === 'defect' ? 'none' : 'defect')}
                >
                  {openDrawer === 'defect' ? 'Cancel' : 'File Jira Sub-task'}
                </button>
              </div>

              {openDrawer === 'defect' && (
                <div
                  style={{
                    marginTop: 6,
                    padding: 10,
                    borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <input
                    className="fg-input mono"
                    style={{ width: 175 }}
                    value={defectCoords}
                    onChange={(e) => setDefectCoords(e.target.value)}
                    placeholder="Timecode / coords"
                  />
                  <input
                    className="fg-input"
                    style={{ flex: 1, minWidth: 220 }}
                    value={defectNote}
                    onChange={(e) => setDefectNote(e.target.value)}
                    placeholder="Engineering defect summary..."
                  />
                  <button type="button" className="fg-btn fg-btn-primary" onClick={handleFileDefect}>
                    Create Sub-task
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
