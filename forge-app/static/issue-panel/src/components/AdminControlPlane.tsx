import React, { useEffect, useState } from 'react';
import {
  BillingMode,
  callBackend,
  copyTextSafe,
  GpuBenchmarkRun,
  GpuConfig,
  ProjectSpendSummary,
} from '../uiTypes';

export function FrameGateMark() {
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

function InteractiveRepoSetupWizard() {
  const [tier, setTier] = useState<'nvidia-l4' | 'nvidia-tesla-t4' | 'nvidia-a100-40gb'>(
    'nvidia-l4'
  );
  const [ttlSec, setTtlSec] = useState<number>(600);
  const [maxRunUsd, setMaxRunUsd] = useState<string>('0.35');
  const [enableRender, setEnableRender] = useState(true);
  const [enableSim, setEnableSim] = useState(true);
  const [enableCuda, setEnableCuda] = useState(true);
  const [copiedYaml, setCopiedYaml] = useState(false);

  const lines: string[] = [
    '# .framegate.yml — repository-versioned GPU allowlist & container profiles',
    'version: 1',
    'gpu:',
    `  tier: ${tier}          # Enforces Spot tier & lead-approval policy`,
    `  ttlSeconds: ${ttlSec}        # GCP scheduling.maxRunDuration auto-DELETE`,
    `  maxCostPerRunUsd: ${maxRunUsd}`,
    'profiles:',
  ];
  if (enableRender) {
    lines.push(
      '  render-diff:',
      '    image: ghcr.io/gtanczyk/framegate-vulkan-runner:4.3',
      '    command: framegate-vulkan-bench --frames 600 --ssim-baseline main',
      '    allowFlags: [--scene, --resolution, --ref]'
    );
  }
  if (enableSim) {
    lines.push(
      '  sim-walkthrough:',
      '    image: ghcr.io/gtanczyk/framegate-sim-nvenc:2026.1',
      '    command: framegate-sim-record --duration 8s --nvenc --out /artifacts/walkthrough.mp4',
      '    allowFlags: [--suite, --duration, --ref]'
    );
  }
  if (enableCuda) {
    lines.push(
      '  cuda-bench:',
      '    image: nvcr.io/nvidia/pytorch:24.10-py3',
      '    command: python3 bench_gpu_compute.py --dtype fp16 --requests 1024',
      '    allowFlags: [--dtype, --requests, --ref]'
    );
  }
  const generatedYaml = lines.join('\n');

  const handleCopyYaml = async () => {
    const ok = await copyTextSafe(generatedYaml);
    if (ok) {
      setCopiedYaml(true);
      window.setTimeout(() => setCopiedYaml(false), 1600);
    }
  };

  return (
    <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="fg-grid-2">
        <div className="fg-panel" style={{ padding: 12 }}>
          <div className="fg-row" style={{ marginBottom: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Interactive .framegate.yml Policy Builder</strong>
            <button type="button" className="fg-chip mono" onClick={handleCopyYaml}>
              {copiedYaml ? 'Copied .framegate.yml' : 'Copy .framegate.yml'}
            </button>
          </div>

          <div className="fg-grid-3" style={{ marginBottom: 8 }}>
            <div>
              <label className="fg-field-label">Spot GPU Tier</label>
              <select
                className="fg-select mono"
                value={tier}
                onChange={(e) =>
                  setTier(e.target.value as 'nvidia-l4' | 'nvidia-tesla-t4' | 'nvidia-a100-40gb')
                }
              >
                <option value="nvidia-l4">nvidia-l4 (24GB)</option>
                <option value="nvidia-tesla-t4">nvidia-tesla-t4 (16GB)</option>
                <option value="nvidia-a100-40gb">nvidia-a100 (Lead Gate)</option>
              </select>
            </div>
            <div>
              <label className="fg-field-label">Hard VM TTL</label>
              <select
                className="fg-select mono"
                value={ttlSec}
                onChange={(e) => setTtlSec(Number(e.target.value))}
              >
                <option value={300}>300s (5 min)</option>
                <option value={600}>600s (10 min)</option>
                <option value={900}>900s (15 min)</option>
              </select>
            </div>
            <div>
              <label className="fg-field-label">Max Run Cap ($)</label>
              <input
                className="fg-input mono"
                value={maxRunUsd}
                onChange={(e) => setMaxRunUsd(e.target.value)}
              />
            </div>
          </div>

          <div className="fg-cluster" style={{ marginBottom: 8 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={enableRender}
                onChange={(e) => setEnableRender(e.target.checked)}
              />
              render-diff
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={enableSim}
                onChange={(e) => setEnableSim(e.target.checked)}
              />
              sim-walkthrough
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={enableCuda}
                onChange={(e) => setEnableCuda(e.target.checked)}
              />
              cuda-bench
            </label>
          </div>

          <pre className="fg-console mono">{generatedYaml}</pre>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="fg-panel" style={{ padding: 12 }}>
            <div className="fg-row" style={{ marginBottom: 6 }}>
              <strong style={{ fontSize: 12.5 }}>Zero-Config Auto-Discovery Fallback</strong>
              <span className="fg-pill">Day-0 Onboarding</span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
              When a repository has no <code className="mono">.framegate.yml</code>, FrameGate
              inspects the linked Jira Development branch or Bitbucket PR for{' '}
              <code className="mono">Dockerfile.gpu</code>, <code className="mono">bench_*.py</code>
              , or <code className="mono">project.godot</code> and maps intents onto standard
              sandboxed images.
            </p>
          </div>

          <div className="fg-panel" style={{ padding: 12 }}>
            <strong style={{ fontSize: 12.5, display: 'block', marginBottom: 6 }}>
              3-Step Atlassian Surface Wiring Checklist
            </strong>
            <ol
              style={{
                margin: 0,
                paddingLeft: 18,
                fontSize: 12,
                color: 'var(--text-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <li>
                <strong>Confluence Spec SLA:</strong> Insert{' '}
                <code className="mono">/FrameGate GPU SLA</code> on your engineering spec page and
                link it to the Jira issue (FPS, VRAM, or p99 ms).
              </li>
              <li>
                <strong>Jira Workflow Gate:</strong> Add validator{' '}
                <code className="mono">FrameGate GPU Quality Gate</code> on transition to{' '}
                <em>Done / Ready for Release</em>.
              </li>
              <li>
                <strong>Bitbucket Cloud PRs:</strong> Copy{' '}
                <code className="mono">FRAMEGATE_JIRA_WEBTRIGGER_URL</code> and{' '}
                <code className="mono">FRAMEGATE_HMAC_SECRET</code> from the FinOps tab into
                Bitbucket Repository Settings.
              </li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdminControlPlaneView() {
  const [tab, setTab] = useState<'finops' | 'devsetup'>('finops');
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [saJson, setSaJson] = useState('');
  const [spend, setSpend] = useState(0);
  const [fleet, setFleet] = useState<GpuBenchmarkRun[]>([]);
  const [projectSpend, setProjectSpend] = useState<ProjectSpendSummary[]>([]);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [copiedField, setCopiedField] = useState<string>('');
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [repoToken, setRepoToken] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [verifyingPlanner, setVerifyingPlanner] = useState(false);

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

  const handleCopyField = async (key: string, val: string) => {
    if (!val) return;
    const ok = await copyTextSafe(val);
    if (ok) {
      setCopiedField(key);
      window.setTimeout(() => setCopiedField(''), 1500);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await callBackend<{ config: GpuConfig }>('saveAdminConfig', {
        config,
        serviceAccountJson: saJson,
        projectRepoToken: repoToken,
        anthropicApiKey: anthropicKey,
      });
      setConfig(res.config);
      setSaJson('');
      setRepoToken('');
      setAnthropicKey('');
      setBanner({
        ok: true,
        text: 'Saved Compute, FinOps guardrails, and encrypted BYOK/BYOC credentials in Forge Secret Storage.',
      });
    } catch (err) {
      setBanner({ ok: false, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyPlanner = async () => {
    setVerifyingPlanner(true);
    setBanner(null);
    try {
      const res = await callBackend<{ ok: boolean; message: string }>('verifyPlannerKey', {
        anthropicApiKey: anthropicKey,
        plannerModel: config.plannerModel,
      });
      setBanner({ ok: res.ok, text: res.message });
    } catch (err) {
      setBanner({ ok: false, text: (err as Error).message });
    } finally {
      setVerifyingPlanner(false);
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
            <span
              className={billingMode === 'byoc' ? 'fg-pill fg-pill-pass' : 'fg-pill fg-pill-accent'}
            >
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
            Developer &amp; Repo Policy Builder (.framegate.yml)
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
          <InteractiveRepoSetupWizard />
        ) : (
          <form
            onSubmit={handleSave}
            style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            {/* 1. Compute & Billing Architecture */}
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
                  className={`fg-mode-card ${
                    billingMode === 'sandbox' ? 'fg-mode-card-active' : ''
                  }`}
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
                  className={`fg-mode-card ${
                    billingMode === 'managed' ? 'fg-mode-card-active' : ''
                  }`}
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

            {/* 2. FinOps Budget & Zero-Zombie Hardware Guardrails */}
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
                  <button type="button" className="fg-btn fg-btn-ghost" onClick={handleResetSpend}>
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
                          gpuType: e.target.value as GpuConfig['gpuType'],
                          machineType:
                            e.target.value === 'nvidia-l4'
                              ? 'g2-standard-4'
                              : e.target.value === 'cpu-software'
                                ? 'e2-standard-4'
                                : 'n1-standard-4',
                        })
                      }
                    >
                      <option value="nvidia-l4">NVIDIA L4 · 24 GB VRAM (~$0.24/hr Spot)</option>
                      <option value="nvidia-tesla-t4">
                        NVIDIA T4 · 16 GB VRAM (~$0.11/hr Spot)
                      </option>
                      <option value="cpu-software">
                        CPU only · software Vulkan, no GPU quota (~$0.04/hr Spot)
                      </option>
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

            {/* 3. BYOK Intent Planner (Customer Anthropic Account · Zero Vendor Infra) */}
            <div className="fg-panel" style={{ padding: 12 }}>
              <div className="fg-row" style={{ marginBottom: 6 }}>
                <strong style={{ fontSize: 12.5 }}>
                  BYOK Intent Planner (Claude Managed Agents · Customer Anthropic Account)
                </strong>
                <span
                  className={`fg-pill mono ${config.hasAnthropicApiKey ? 'fg-pill-pass' : 'fg-pill-warn'}`}
                >
                  Anthropic Key: {config.hasAnthropicApiKey ? 'Stored (Encrypted)' : 'Not Set'}
                </span>
              </div>
              <p style={{ margin: '0 0 8px', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Zero vendor infrastructure: FrameGate stores your workspace&apos;s{' '}
                <code className="mono">ANTHROPIC_API_KEY</code> encrypted per Jira installation via
                Forge Secret Storage (<code className="mono">kvs.setSecret</code>) and provisions
                the planner agent directly inside your own Anthropic account.
              </p>

              <div
                style={{
                  display: 'grid',
                  gap: 8,
                  gridTemplateColumns: '2fr 1fr auto',
                  alignItems: 'end',
                }}
              >
                <div>
                  <label className="fg-field-label">
                    Anthropic API Key (Write-only · Stored per installation via Forge kvs.setSecret)
                  </label>
                  <input
                    className="fg-input mono"
                    type="password"
                    placeholder={
                      config.hasAnthropicApiKey
                        ? '•••••••• (encrypted key stored — paste to rotate)'
                        : 'sk-ant-api03-...'
                    }
                    value={anthropicKey}
                    onChange={(e) => setAnthropicKey(e.target.value)}
                  />
                </div>
                <div>
                  <label className="fg-field-label">Planner Model</label>
                  <input
                    className="fg-input mono"
                    placeholder="claude-opus-5-5"
                    value={config.plannerModel || 'claude-opus-5-5'}
                    onChange={(e) => setConfig({ ...config, plannerModel: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  className="fg-btn"
                  disabled={verifyingPlanner}
                  onClick={handleVerifyPlanner}
                >
                  {verifyingPlanner ? 'Checking Key...' : 'Verify Anthropic Key'}
                </button>
              </div>
            </div>

            {/* 4. BYOC Cloud Credentials & Bitbucket HMAC Bridge */}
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

              <div style={{ marginBottom: 8, display: 'grid', gap: 8, gridTemplateColumns: '2fr 1fr 1fr' }}>
                <div>
                  <label className="fg-field-label">
                    Project Repository (git URL the GPU runner checks out)
                  </label>
                  <input
                    className="fg-input mono"
                    placeholder="https://github.com/acme/harbor-game  (empty = bundled sample project)"
                    value={config.projectRepoUrl || ''}
                    onChange={(e) => setConfig({ ...config, projectRepoUrl: e.target.value })}
                  />
                </div>
                <div>
                  <label className="fg-field-label">Godot Project Subdirectory</label>
                  <input
                    className="fg-input mono"
                    placeholder="(auto-detect project.godot)"
                    value={config.projectSubdir || ''}
                    onChange={(e) => setConfig({ ...config, projectSubdir: e.target.value })}
                  />
                </div>
                <div>
                  <label className="fg-field-label">
                    Repo Access Token {config.hasProjectRepoToken ? '(stored)' : '(private repos)'}
                  </label>
                  <input
                    className="fg-input mono"
                    type="password"
                    placeholder="write-only"
                    value={repoToken}
                    onChange={(e) => setRepoToken(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 8, display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr' }}>
                <div>
                  <label className="fg-field-label">GPU Runner Container Image</label>
                  <input
                    className="fg-input mono"
                    value={config.runnerImage || ''}
                    onChange={(e) => setConfig({ ...config, runnerImage: e.target.value })}
                  />
                </div>
                <div>
                  <label className="fg-field-label">VM Boot Image (NVIDIA driver + Docker)</label>
                  <input
                    className="fg-input mono"
                    value={config.vmSourceImage || ''}
                    onChange={(e) => setConfig({ ...config, vmSourceImage: e.target.value })}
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
                  <div className="fg-row" style={{ marginBottom: 3 }}>
                    <label className="fg-field-label" style={{ marginBottom: 0 }}>
                      FRAMEGATE_JIRA_WEBTRIGGER_URL
                    </label>
                    <button
                      type="button"
                      className="fg-chip mono"
                      onClick={() => handleCopyField('url', config.webtriggerUrl || '')}
                    >
                      {copiedField === 'url' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <input className="fg-input mono" readOnly value={config.webtriggerUrl || ''} />
                </div>
                <div>
                  <div className="fg-row" style={{ marginBottom: 3 }}>
                    <label className="fg-field-label" style={{ marginBottom: 0 }}>
                      FRAMEGATE_HMAC_SECRET
                    </label>
                    <button
                      type="button"
                      className="fg-chip mono"
                      onClick={() => handleCopyField('sec', config.callbackSecret || '')}
                    >
                      {copiedField === 'sec' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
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

            {/* 4. Recent Ephemeral Spot GPU Fleet */}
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
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              Reclaimed
                            </span>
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
