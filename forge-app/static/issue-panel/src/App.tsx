import React, { useEffect, useRef, useState } from 'react';
import { view } from '@forge/bridge';
import { AdminControlPlaneView, FrameGateMark } from './components/AdminControlPlane';
import { CudaComputeProfilerView } from './components/CudaComputeProfilerView';
import { RunProgress } from './components/LiveExecutionTheater';
import { RealRunEvidenceView } from './components/RealRunEvidenceView';
import { SimVideoTelemetryView } from './components/SimVideoTelemetryView';
import { VisualDiffInspector } from './components/VisualDiffInspector';
import {
  callBackend,
  GpuBenchmarkRun,
  GpuConfig,
  GpuExecutionPlan,
  PerformanceSla,
  SCENARIO_PRESETS,
  WorkloadKind,
} from './uiTypes';

declare global {
  interface Window {
    __FG_STANDALONE_PREVIEW__?: boolean;
  }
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
  const series = latest?.fpsSeries?.length ? latest.fpsSeries : [64, 72, 76, 78, 77, 79, 78];
  const sparkPoints = series
    .map((val, idx) => {
      const x = (idx / Math.max(1, series.length - 1)) * 140;
      const y = 26 - Math.min(24, Math.max(2, ((val - 20) / 75) * 24));
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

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
        <div className="fg-cluster">
          {latest && (
            <svg width="140" height="28" viewBox="0 0 140 28" aria-label="FPS trend sparkline">
              <polyline
                points={sparkPoints}
                fill="none"
                stroke={latest.status === 'SHIP' ? 'var(--pass-fg)' : 'var(--fail-fg)'}
                strokeWidth="2"
              />
            </svg>
          )}
          {!latest ? (
            <span className="fg-pill mono">UNVERIFIED</span>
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
      </div>

      <div className="fg-metrics-strip">
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Min Avg Frame Rate</div>
          <div className="fg-metric-value mono">&ge; {data.sla.minAvgFps} FPS</div>
          <div className="fg-metric-sub">
            {latest ? `Latest: ${latest.avgFps.toFixed(1)} FPS` : data.sla.resolution}
          </div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Min 1% Low</div>
          <div className="fg-metric-value mono">&ge; {data.sla.minOnePercentLowFps} FPS</div>
          <div className="fg-metric-sub">
            {latest ? `Latest: ${latest.onePercentLowFps.toFixed(1)} FPS` : 'Frame-time stability'}
          </div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Max Decode Latency (p99)</div>
          <div className="fg-metric-value mono">&le; {data.sla.maxP99LatencyMs ?? 45} ms</div>
          <div className="fg-metric-sub">CUDA / inference workloads</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Max GPU Memory</div>
          <div className="fg-metric-value mono">&le; {data.sla.maxVramGb.toFixed(1)} GB</div>
          <div className="fg-metric-sub">
            {latest ? `Latest: ${latest.peakVramGb.toFixed(1)} GB` : data.sla.targetGpu}
          </div>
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
  const isStandalonePreview = Boolean(window.__FG_STANDALONE_PREVIEW__);
  const [moduleKey, setModuleKey] = useState<string>('framegate-issue-panel');
  const [darkPreview, setDarkPreview] = useState<boolean>(false);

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
  const [openDrawer, setOpenDrawer] = useState<'none' | 'plan' | 'defect'>('none');

  // Defect sub-task form
  const [defectCoords, setDefectCoords] = useState('x:1284, y:612 · harbor_dock_pbr');
  const [defectNote, setDefectNote] = useState(
    'NaN specular water shader / frame-time spike exceeding Confluence SLA'
  );
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);


  useEffect(() => {
    try {
      view.theme.enable();
    } catch {
      // outside Atlassian host iframe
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

  // While a run is in flight, poll the backend for its real state.
  const hasRunningRun = runs.some((r) => r.status === 'RUNNING');
  useEffect(() => {
    if (!hasRunningRun || !issueKey) return;
    const timer = window.setInterval(async () => {
      try {
        const data = await callBackend<{ runs: GpuBenchmarkRun[]; sprintSpendUsd: number }>(
          'getIssueDashboard',
          { issueKey }
        );
        setRuns(data.runs || []);
        setSprintSpendUsd(data.sprintSpendUsd || 0);
      } catch {
        // transient; next tick retries
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [hasRunningRun, issueKey]);

  const toggleStandaloneTheme = () => {
    const next = !darkPreview;
    setDarkPreview(next);
    document.documentElement.setAttribute('data-color-mode', next ? 'dark' : 'light');
  };

  const renderStandaloneBar = () => {
    if (!isStandalonePreview) return null;
    return (
      <div
        className="fg-panel"
        style={{
          padding: '7px 12px',
          marginBottom: 4,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          background: 'var(--bg-subtle)',
        }}
      >
        <div className="fg-cluster">
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>
            UX v3 Interactive Surface Switcher:
          </span>
          <div className="fg-seg">
            {[
              { key: 'framegate-issue-panel', label: 'Jira Issue Panel' },
              { key: 'framegate-confluence-macro', label: 'Confluence SLA Macro' },
              { key: 'framegate-admin-page', label: 'Jira Admin & FinOps' },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                className={`fg-seg-btn ${moduleKey === item.key ? 'fg-seg-btn-active' : ''}`}
                onClick={() => setModuleKey(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="fg-chip mono" onClick={toggleStandaloneTheme}>
          Theme: {darkPreview ? 'Dark' : 'Light'}
        </button>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="fg-panel" style={{ padding: 16, color: 'var(--text-secondary)' }}>
        Initializing FrameGate Cloud GPU Agent...
      </div>
    );
  }

  if (moduleKey === 'framegate-admin-page') {
    return (
      <div className="fg-root">
        {renderStandaloneBar()}
        <AdminControlPlaneView />
      </div>
    );
  }

  if (moduleKey === 'framegate-confluence-macro') {
    return (
      <div className="fg-root">
        {renderStandaloneBar()}
        <ConfluenceMacroView />
      </div>
    );
  }

  const currentIdx = runs.findIndex((r) => r.runId === selectedRunId);
  const resolvedIdx = currentIdx >= 0 ? currentIdx : 0;
  const currentRun = runs[resolvedIdx] || null;
  const previousRun = runs[resolvedIdx + 1] || null;

  const activePlan = currentRun?.plan || null;
  const currentWorkload: WorkloadKind = currentRun?.plan?.workloadKind || '3d-scene-benchmark';
  const maxP99Sla = sla?.maxP99LatencyMs ?? 45.0;
  const gpuShortLabel =
    config?.gpuType === 'cpu-software'
      ? 'CPU'
      : (config?.gpuType || 'nvidia-l4').replace('nvidia-', '').toUpperCase();

  const handleTogglePlanDrawer = () => {
    setOpenDrawer(openDrawer === 'plan' ? 'none' : 'plan');
  };

  const handleRunOnGpu = async () => {
    if (running) return;
    setRunning(true);
    setStatusNotice(null);
    try {
      // Returns as soon as the run is accepted; planning and execution continue in the
      // backend and are picked up by the polling effect below.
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

  const handlePinFromInspector = (coords: string, summary: string) => {
    setDefectCoords(coords);
    setDefectNote(summary);
    setOpenDrawer('defect');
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

  return (
    <div className="fg-root">
      {renderStandaloneBar()}

      <div className="fg-panel">
        {/* Top Cockpit Bar */}
        <div className="fg-topbar">
          <div className="fg-brand">
            <FrameGateMark />
            <div>
              <div className="fg-title">FrameGate Cloud GPU Verification</div>
              <div className="fg-subtitle">
                Ephemeral Spot {gpuShortLabel} · Hypervisor auto-delete · Polymorphic evidence
              </div>
            </div>
          </div>

          <div className="fg-cluster">
            <span className="fg-pill mono">
              {config?.mode === 'gcp' ? 'BYOC Spot' : 'Sandbox'} · $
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
                  {runs.map((r, i) => (
                    <option key={r.runId} value={r.runId}>
                      #{runs.length - i} {r.buildId} · {r.status}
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

            {currentRun && !running && (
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

        {/* Live Atlassian & Repo Context Strip */}
        <div className="fg-context-bar">
          <div className="fg-cluster">
            <span className="fg-context-tag mono" title={sla?.sourceTitle || 'Confluence SLA'}>
              Confluence SLA: &ge;{sla?.minAvgFps ?? 60} FPS · &le;{maxP99Sla}ms p99 · &le;
              {(sla?.maxVramGb ?? 6.0).toFixed(1)}GB
            </span>
            {currentRun?.effectiveSla?.overriddenByRepoPolicy && (
              <span className="fg-context-tag mono">
                .framegate.yml overrides: {currentRun.effectiveSla.overriddenByRepoPolicy.join(', ')}
              </span>
            )}
          </div>
          <span
            className={`fg-pill mono ${config?.hasAnthropicApiKey === false ? 'fg-pill-warn' : 'fg-pill-accent'}`}
          >
            Planner: Claude managed agent
            {config?.hasAnthropicApiKey === false
              ? ' · key required in Admin'
              : currentRun?.plan?.plannerInspectedRepository
                ? ' · repository inspected'
                : ''}
          </span>
        </div>

        {config?.hasAnthropicApiKey === false && (
          <div
            style={{
              margin: '8px 14px 0',
              padding: '8px 12px',
              borderRadius: 6,
              fontSize: 12,
              border: '1px solid var(--warn-border)',
              background: 'var(--warn-bg)',
              color: 'var(--warn-fg)',
            }}
          >
            <strong>Admin setup required (BYOK · 0% vendor infra):</strong> A Jira administrator
            must configure your workspace&apos;s <code className="mono">ANTHROPIC_API_KEY</code> in{' '}
            <strong>Jira Settings &rarr; Apps &rarr; FrameGate Compute &amp; FinOps</strong> before
            running the intent planner.
          </div>
        )}

        {/* Natural Language Intent Composer */}
        <div className="fg-composer">
          <div className="fg-composer-box">
            <textarea
              rows={2}
              className="fg-composer-textarea"
              value={intentText}
              onChange={(e) => setIntentText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleRunOnGpu();
                }
              }}
              placeholder="Type verification intent in English or Polish (e.g. Before/After render diff, simulation video walkthrough, or CUDA/vLLM p99 benchmark)..."
            />
            <div className="fg-composer-meta">
              <div className="fg-cluster">
                <span>Target Ref:</span>
                <input
                  className="fg-input mono"
                  style={{ width: 132, padding: '2px 6px', fontSize: 11 }}
                  value={refInput}
                  onChange={(e) => setRefInput(e.target.value)}
                  placeholder="fix/water-ssr"
                />
              </div>
              <span className="mono" style={{ fontSize: 10.5 }}>
                Ctrl/Cmd + Enter to run
              </span>
            </div>
          </div>

          <div className="fg-row">
            <div className="fg-cluster">
              {SCENARIO_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={`fg-chip ${refInput === preset.ref ? 'fg-chip-active' : ''}`}
                  onClick={() => {
                    setIntentText(preset.intent);
                    setRefInput(preset.ref);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="fg-cluster">
              <button type="button" className="fg-btn fg-btn-ghost" onClick={handleTogglePlanDrawer}>
                {openDrawer === 'plan' ? 'Hide plan' : 'Execution plan'}
              </button>
              <button
                type="button"
                className="fg-btn fg-btn-primary"
                disabled={running}
                onClick={handleRunOnGpu}
              >
                <span>{running ? 'Running on Spot GPU...' : 'Run on Cloud GPU'}</span>
                {!running && <span className="fg-kbd mono">&crarr;</span>}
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

        {/* Live 5-Stage Execution Theater vs Clean Empty State vs Polymorphic Inspector */}
        {currentRun && currentRun.status === 'RUNNING' ? (
          <RunProgress
            run={currentRun}
            gpuLabel={gpuShortLabel}
            zone={config?.gcpZone || 'us-central1-a'}
            ttlMinutes={config?.defaultTtlMinutes ?? 10}
          />
        ) : !currentRun ? (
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
            <span style={{ maxWidth: 500, fontSize: 12, color: 'var(--text-muted)' }}>
              Pick a preset chip above or type an intent in English or Polish. FrameGate compiles a
              containerized execution plan, boots an ephemeral Spot {gpuShortLabel} VM, captures
              interactive evidence, and reclaims the VM immediately.
            </span>
          </div>
        ) : (
          <>
            {/* Compact 4-Step Execution Trace + Run-to-Run Delta Badge */}
            <div className="fg-trace">
              <div className="fg-trace-steps">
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
                  <strong>3. Spot {gpuShortLabel}</strong>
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

              {previousRun && (
                <span className="fg-pill mono" title="Comparing deltas against previous issue run">
                  vs {previousRun.buildId}: {previousRun.status} &rarr; {currentRun.status}
                </span>
              )}
            </div>

            {currentRun.simulated || currentRun.mode === 'sandbox' ? (
              <div className="fg-pill fg-pill-warn" style={{ whiteSpace: 'normal', padding: '6px 10px' }}>
                Evaluation Sandbox: the plan below is real, the numbers and images are simulated. No
                GPU was used. Switch to BYOC in Compute &amp; FinOps for measured results.
              </div>
            ) : null}

            {/* Simulated runs keep the illustrative views; real runs show only runner evidence. */}
            {currentRun.mode === 'gcp' ? (
              <>
                {currentWorkload === '3d-scene-benchmark' || currentWorkload === 'video-flythrough' ? (
                  <VisualDiffInspector
                    run={currentRun}
                    previousRun={previousRun}
                    sceneName={sceneName}
                    sla={currentRun.effectiveSla || sla}
                    onPinDefect={handlePinFromInspector}
                  />
                ) : null}
                <RealRunEvidenceView run={currentRun} sla={currentRun.effectiveSla || sla} />
              </>
            ) : currentWorkload === 'cuda-compute' ? (
              <CudaComputeProfilerView run={currentRun} previousRun={previousRun} sla={sla} />
            ) : currentWorkload === 'video-flythrough' ? (
              <SimVideoTelemetryView
                run={currentRun}
                sla={sla}
                onSelectEventForDefect={handlePinFromInspector}
              />
            ) : (
              <VisualDiffInspector
                run={currentRun}
                previousRun={previousRun}
                sceneName={sceneName}
                sla={sla}
                onPinDefect={handlePinFromInspector}
              />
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
                    marginTop: 4,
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
                    style={{ width: 185 }}
                    value={defectCoords}
                    onChange={(e) => setDefectCoords(e.target.value)}
                    placeholder="Pixel (x,y) or timecode"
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
