import React, { useEffect, useRef, useState } from 'react';
import { invoke, view } from '@forge/bridge';

interface PerformanceSla {
  sourceTitle: string;
  sourceUrl?: string;
  targetGpu: string;
  resolution: string;
  minAvgFps: number;
  minOnePercentLowFps: number;
  maxVramGb: number;
}

interface GpuExecutionPlan {
  intent: string;
  workloadKind: '3d-scene-benchmark' | 'video-flythrough' | 'cuda-compute' | 'custom-gpu-script';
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
}

interface GeneratedArtifact {
  kind: 'screenshots' | 'video' | 'fps-telemetry' | 'compute-metrics' | 'logs';
  title: string;
  description: string;
  mimeType: string;
  metrics?: Record<string, string | number>;
}

interface GpuConfig {
  mode: 'sandbox' | 'gcp';
  gcpProjectId: string;
  gcpZone: string;
  gpuType: 'nvidia-l4' | 'nvidia-tesla-t4';
  machineType: 'g2-standard-4' | 'n1-standard-4';
  runnerImage: string;
  sprintBudgetUsd: number;
  defaultTtlMinutes: number;
  hasServiceAccountSecret?: boolean;
  webtriggerUrl?: string;
  callbackSecret?: string;
}

interface GpuBenchmarkRun {
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
  intent?: string;
  plan?: GpuExecutionPlan;
  artifacts?: GeneratedArtifact[];
  computeResults?: Record<string, string | number>;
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

const INTENT_PRESETS: Array<{ label: string; intent: string; buildId: string }> = [
  {
    label: '🎯 3D Screenshoty + 60 FPS SLA (build-142)',
    buildId: 'build-142',
    intent:
      'Zweryfikuj poprawkę shadera w build-142: zrób porównanie screenshotów Before/After, zmierz FPS oraz VRAM względem budżetu z Confluence i zaktualizuj Jira Workflow Gate oraz Bitbucket PR.',
  },
  {
    label: '💥 Regresja shadera (build-141 • BLOCK)',
    buildId: 'build-141',
    intent:
      'Sprawdź build-141 na scenie bagien, złap screenshoty błędów shadera i zablokuj przejście na Done oraz Merge w Bitbuckecie, jeśli FPS spadnie poniżej SLA.',
  },
  {
    label: '🎬 Nagraj 6s Wideo Przelotu Kamery',
    buildId: 'build-142',
    intent:
      'Nagraj 6-sekundowy film przelotu kamery w 1080p60 (NVENC WebM) dla build-142, policz spadki klatek i podepnij nagranie oraz logi pod zadanie.',
  },
  {
    label: '🧮 Obliczenia CUDA / PyTorch (Latency & TFLOPS)',
    buildId: 'build-142',
    intent:
      'Spakuj i uruchom skrypt obliczeniowy PyTorch CUDA w FP16 na karcie NVIDIA L4, oblicz throughput, opóźnienie p99 oraz TFLOPS i zwróć tabelę wyników.',
  },
];

function drawSwampScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  isBroken: boolean,
  phase: number,
  camShift: number
) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, isBroken ? '#2a1026' : '#081b29');
  sky.addColorStop(1, isBroken ? '#4c1d3d' : '#133a47');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = isBroken ? 'rgba(244, 63, 94, 0.35)' : 'rgba(52, 211, 153, 0.25)';
  ctx.beginPath();
  ctx.arc(w * 0.75 + camShift * 0.2, h * 0.24, 30, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 8; i++) {
    const tx = (((i * 105 + camShift * 0.7) % (w + 80)) + (w + 80)) % (w + 80) - 40;
    ctx.fillStyle = '#0b1922';
    ctx.fillRect(tx, h * 0.2, 13, h * 0.42);
    ctx.beginPath();
    ctx.arc(tx + 6, h * 0.22, 26, 0, Math.PI * 2);
    ctx.fill();
  }

  if (isBroken) {
    const tile = 18;
    for (let y = Math.floor(h * 0.58); y < h; y += tile) {
      for (let x = 0; x < w; x += tile) {
        const odd = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 === 0;
        ctx.fillStyle = odd ? '#ff00dc' : '#14081c';
        ctx.fillRect(x, y, tile, tile);
      }
    }
  } else {
    const water = ctx.createLinearGradient(0, h * 0.58, 0, h);
    water.addColorStop(0, '#133b42');
    water.addColorStop(1, '#07161b');
    ctx.fillStyle = water;
    ctx.fillRect(0, h * 0.58, w, h * 0.42);

    ctx.strokeStyle = 'rgba(110, 231, 183, 0.22)';
    for (let i = 1; i <= 5; i++) {
      const yy = h * 0.58 + i * i * 2.8;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(w, yy);
      ctx.stroke();
    }
  }

  const count = isBroken ? 85 : 24;
  ctx.fillStyle = isBroken ? 'rgba(255, 90, 90, 0.75)' : 'rgba(209, 250, 229, 0.55)';
  for (let p = 0; p < count; p++) {
    const px = (((p * 73 + phase * 3 + camShift) % w) + w) % w;
    const py = (p * 41 + phase * 5) % h;
    ctx.fillRect(px, py, isBroken ? 4 : 1.5, isBroken ? 4 : 7);
  }
}

async function callBackend<T>(functionKey: string, payload?: Record<string, unknown>): Promise<T> {
  const res = await invoke<T>(functionKey, payload);
  if (res && typeof res === 'object' && 'body' in res && 'metadata' in res) {
    return (res as { body: T }).body;
  }
  return res as T;
}

function AdminConfigView() {
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [saJson, setSaJson] = useState('');
  const [spend, setSpend] = useState(0);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => {
    callBackend<{ config: GpuConfig; sprintSpendUsd: number }>('getAdminConfig').then((res) => {
      setConfig(res.config);
      setSpend(res.sprintSpendUsd);
    });
  }, []);

  if (!config) {
    return <div className="fg-card">Ładowanie konfiguracji FrameGate GPU...</div>;
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setToast('');
    try {
      const res = await callBackend<{ config: GpuConfig }>('saveAdminConfig', {
        config,
        serviceAccountJson: saJson,
      });
      setConfig(res.config);
      setSaJson('');
      setToast('Zapisano konfigurację w Forge KVS i zaszyfrowanym Secret Store.');
    } catch (err) {
      setToast(`Błąd zapisu: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="fg-shell" onSubmit={handleSave}>
      <div className="fg-card">
        <div className="fg-row" style={{ marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0 }}>FrameGate — Konfiguracja Cloud GPU & Mostu Bitbucket</h3>
            <div style={{ color: 'var(--fg-muted)', fontSize: 12 }}>
              Tryb Demo Sandbox działa bez kluczy. Tryb Live GCP GPU używa Vertex AI Gemini + Compute Engine Spot GPU.
            </div>
          </div>
          <span className="fg-badge fg-badge-run">
            Zużycie sprintu: ${spend.toFixed(3)} / ${config.sprintBudgetUsd.toFixed(2)}
          </span>
        </div>

        <div className="fg-grid-4" style={{ marginBottom: 12 }}>
          <div>
            <label className="fg-kpi-label">Tryb wykonania</label>
            <select
              className="fg-select"
              value={config.mode}
              onChange={(e) => setConfig({ ...config, mode: e.target.value as 'sandbox' | 'gcp' })}
            >
              <option value="sandbox">Demo Sandbox (Zero-Config)</option>
              <option value="gcp">Live GCP Spot GPU + Vertex Gemini</option>
            </select>
          </div>
          <div>
            <label className="fg-kpi-label">GCP Project ID</label>
            <input
              className="fg-input"
              placeholder="my-gamedev-gpu-proj"
              value={config.gcpProjectId}
              onChange={(e) => setConfig({ ...config, gcpProjectId: e.target.value })}
            />
          </div>
          <div>
            <label className="fg-kpi-label">Strefa GCP</label>
            <input
              className="fg-input"
              value={config.gcpZone}
              onChange={(e) => setConfig({ ...config, gcpZone: e.target.value })}
            />
          </div>
          <div>
            <label className="fg-kpi-label">Profil karty GPU</label>
            <select
              className="fg-select"
              value={config.gpuType}
              onChange={(e) => {
                const gpuType = e.target.value as 'nvidia-l4' | 'nvidia-tesla-t4';
                setConfig({
                  ...config,
                  gpuType,
                  machineType: gpuType === 'nvidia-l4' ? 'g2-standard-4' : 'n1-standard-4',
                });
              }}
            >
              <option value="nvidia-l4">NVIDIA L4 (24 GB • g2-standard-4)</option>
              <option value="nvidia-tesla-t4">NVIDIA Tesla T4 (16 GB • n1-standard-4)</option>
            </select>
          </div>
        </div>

        <div className="fg-grid-4" style={{ marginBottom: 12 }}>
          <div style={{ gridColumn: 'span 2' }}>
            <label className="fg-kpi-label">Obraz kontenera Executor Agenta (Artifact Registry / GHCR)</label>
            <input
              className="fg-input"
              value={config.runnerImage}
              onChange={(e) => setConfig({ ...config, runnerImage: e.target.value })}
            />
          </div>
          <div>
            <label className="fg-kpi-label">Limit budżetu sprintu (USD)</label>
            <input
              type="number"
              step="1"
              className="fg-input"
              value={config.sprintBudgetUsd}
              onChange={(e) => setConfig({ ...config, sprintBudgetUsd: Number(e.target.value) })}
            />
          </div>
          <div>
            <label className="fg-kpi-label">Auto-Shutdown TTL (minuty)</label>
            <input
              type="number"
              min="2"
              max="120"
              className="fg-input"
              value={config.defaultTtlMinutes}
              onChange={(e) => setConfig({ ...config, defaultTtlMinutes: Number(e.target.value) })}
            />
          </div>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label className="fg-kpi-label">
            Klucz GCP Service Account JSON (`@forge/kvs` Secret Store — status:{' '}
            <strong>{config.hasServiceAccountSecret ? 'SKONFIGUROWANY' : 'BRAK'}</strong>)
          </label>
          <textarea
            rows={3}
            className="fg-textarea"
            placeholder="Wklej zawartość pliku service-account.json, aby zaktualizować sekret..."
            value={saJson}
            onChange={(e) => setSaJson(e.target.value)}
          />
        </div>

        <div className="fg-grid-4" style={{ marginBottom: 12 }}>
          <div style={{ gridColumn: 'span 2' }}>
            <label className="fg-kpi-label">Forge Webtrigger URL (dla GCP VM oraz aplikacji Bitbucket PR Gate)</label>
            <input className="fg-input" readOnly value={config.webtriggerUrl || ''} />
          </div>
          <div style={{ gridColumn: 'span 2' }}>
            <label className="fg-kpi-label">Współdzielony sekret HMAC (skopiuj do ustawień FrameGate w Bitbuckecie)</label>
            <input className="fg-input" readOnly value={config.callbackSecret || ''} />
          </div>
        </div>

        <div className="fg-row">
          <button type="submit" className="fg-btn fg-btn-primary" disabled={saving}>
            {saving ? 'Zapisywanie...' : 'Zapisz ustawienia FrameGate'}
          </button>
          {toast && <span style={{ color: 'var(--fg-muted)' }}>{toast}</span>}
        </div>
      </div>
    </form>
  );
}

function ConfluenceMacroView() {
  const [data, setData] = useState<{
    pageTitle: string;
    issueKey: string;
    sceneName: string;
    sla: PerformanceSla;
    mode: string;
    runs: GpuBenchmarkRun[];
  } | null>(null);
  const [issueOverride, setIssueOverride] = useState('');
  const [intentInput, setIntentInput] = useState(
    'Zweryfikuj build-142 względem progów SLA z tej strony Confluence i zbierz screenshoty oraz telemetrię GPU'
  );
  const [running, setRunning] = useState(false);

  const loadMacro = async (override?: string) => {
    const res = await callBackend<{
      pageTitle: string;
      issueKey: string;
      sceneName: string;
      sla: PerformanceSla;
      mode: string;
      runs: GpuBenchmarkRun[];
    }>('getConfluenceMacroData', override ? { issueKeyOverride: override } : {});
    setData(res);
    if (!issueOverride) setIssueOverride(res.issueKey);
  };

  useEffect(() => {
    loadMacro();
  }, []);

  if (!data) {
    return <div className="fg-card">Ładowanie makra FrameGate Live GPU Gate z kontekstu Confluence...</div>;
  }

  const latest = data.runs[0];

  const handleMacroRun = async () => {
    setRunning(true);
    try {
      const res = await callBackend<{ runs: GpuBenchmarkRun[] }>('triggerGpuRun', {
        issueKey: issueOverride || data.issueKey,
        intent: intentInput,
        originSurface: 'confluence',
      });
      setData({ ...data, issueKey: issueOverride || data.issueKey, runs: res.runs });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fg-shell">
      <div className="fg-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="fg-row">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong>FrameGate Live GPU Gate • {data.issueKey}</strong>
              <span className="fg-badge fg-badge-run">{data.sceneName}</span>
              {latest && (
                <span
                  className={`fg-badge ${
                    latest.status === 'SHIP' ? 'fg-badge-ship' : 'fg-badge-block'
                  }`}
                >
                  {latest.status === 'SHIP' ? 'SLA SPEŁNIONE (SHIP)' : 'NARUSZENIE SLA (BLOCK)'}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 4 }}>
              Wykryty budżet na stronie <em>{data.pageTitle}</em>: min. <strong>{data.sla.minAvgFps} FPS</strong> • 1% low{' '}
              <strong>{data.sla.minOnePercentLowFps} FPS</strong> • max VRAM <strong>{data.sla.maxVramGb} GB</strong>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="fg-input"
              style={{ width: 110 }}
              value={issueOverride}
              onChange={(e) => setIssueOverride(e.target.value.toUpperCase())}
              placeholder="GAME-142"
            />
            <button className="fg-btn" onClick={() => loadMacro(issueOverride)}>
              Odśwież
            </button>
          </div>
        </div>

        {latest && (
          <div className="fg-grid-4">
            <div className="fg-kpi">
              <div className="fg-kpi-label">Ostatni Build / Źródło</div>
              <div className="fg-kpi-value">{latest.buildId}</div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">Średnie FPS</div>
              <div
                className="fg-kpi-value"
                style={{ color: latest.status === 'SHIP' ? '#22c55e' : '#f87171' }}
              >
                {latest.avgFps.toFixed(1)} FPS
              </div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">Szczytowe VRAM</div>
              <div className="fg-kpi-value">{latest.peakVramGb.toFixed(1)} GB</div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">Zebrane artefakty</div>
              <div className="fg-kpi-value" style={{ fontSize: 13 }}>
                {(latest.artifacts || []).map((a) => a.kind).join(', ') || 'telemetry'}
              </div>
            </div>
          </div>
        )}

        <div className="fg-row">
          <input
            className="fg-input"
            style={{ flex: 1, minWidth: 220 }}
            value={intentInput}
            onChange={(e) => setIntentInput(e.target.value)}
            placeholder="Wpisz polecenie w języku naturalnym dla Agenta GPU..."
          />
          <button className="fg-btn fg-btn-primary" onClick={handleMacroRun} disabled={running}>
            {running ? 'Wykonywanie...' : '🤖 Zleć Agentowi GPU'}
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
  const [activeTab, setActiveTab] = useState<'bench' | 'artifacts' | 'live'>('bench');
  const [issueKey, setIssueKey] = useState('GAME-142');
  const [sceneName, setSceneName] = useState('Mroczne Bagna');
  const [sla, setSla] = useState<PerformanceSla | null>(null);
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [runs, setRuns] = useState<GpuBenchmarkRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [buildInput, setBuildInput] = useState('build-142');
  const [intentText, setIntentText] = useState(INTENT_PRESETS[0].intent);
  const [previewPlan, setPreviewPlan] = useState<GpuExecutionPlan | null>(null);
  const [showPlanDrawer, setShowPlanDrawer] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [camOffset, setCamOffset] = useState(0);
  const [bugNote, setBugNote] = useState('Błąd kompilacji shadera odbić wody / spadek poniżej 60 FPS');
  const [statusMsg, setStatusMsg] = useState('');

  const compCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fpsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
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
          runs: GpuBenchmarkRun[];
        }>('getIssueDashboard', {});
        setIssueKey(data.issueKey);
        setSceneName(data.sceneName);
        setSla(data.sla);
        setConfig(data.config);
        setRuns(data.runs);
        if (data.runs[0]) {
          setSelectedRunId(data.runs[0].runId);
          setBuildInput(data.runs[0].buildId);
          if (data.runs[0].intent) {
            setIntentText(data.runs[0].intent);
          }
        }
      } catch (err) {
        setStatusMsg(`Tryb podglądu lokalnego (${(err as Error).message})`);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const currentRun = runs.find((r) => r.runId === selectedRunId) || runs[0];
  const displayedPlan = previewPlan || currentRun?.plan || null;

  useEffect(() => {
    const canvas = compCanvasRef.current;
    if (!canvas || activeTab !== 'bench') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const sx = Math.floor((w * splitPct) / 100);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, sx, h);
    ctx.clip();
    drawSwampScene(ctx, w, h, true, 12, 0);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(sx, 0, w - sx, h);
    ctx.clip();
    drawSwampScene(ctx, w, h, currentRun?.status === 'BLOCK', 12, 0);
    ctx.restore();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, h);
    ctx.stroke();

    ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
    ctx.fillRect(8, 8, 225, 24);
    ctx.fillStyle = '#fca5a5';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('REFERENCJA REGRESJI (build-141)', 14, 24);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
    ctx.fillRect(w - 235, 8, 227, 24);
    ctx.fillStyle = currentRun?.status === 'BLOCK' ? '#fca5a5' : '#86efac';
    ctx.fillText(
      `${(currentRun?.buildId || 'build-142').toUpperCase()} • ${currentRun?.avgFps?.toFixed(0) || 78} FPS`,
      w - 226,
      24
    );
  }, [splitPct, currentRun, activeTab]);

  useEffect(() => {
    const canvas = fpsCanvasRef.current;
    if (!canvas || !currentRun || !sla || activeTab !== 'bench') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const padL = 40;
    const padR = 14;
    const padT = 12;
    const padB = 18;
    const cw = w - padL - padR;
    const ch = h - padT - padB;
    const maxVal = Math.max(100, sla.minAvgFps + 20);

    const ySla = padT + ch * (1 - sla.minAvgFps / maxVal);
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(padL, ySla);
    ctx.lineTo(w - padR, ySla);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#f59e0b';
    ctx.font = '11px monospace';
    ctx.fillText(`${sla.minAvgFps}`, 6, ySla + 4);

    const pts =
      currentRun.fpsSeries.length > 1
        ? currentRun.fpsSeries
        : [currentRun.avgFps, currentRun.avgFps];
    const color = currentRun.status === 'SHIP' ? '#22c55e' : '#ef4444';
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach((v, idx) => {
      const x = padL + (idx / (pts.length - 1)) * cw;
      const y = padT + ch * (1 - v / maxVal);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [currentRun, sla, activeTab]);

  useEffect(() => {
    if (activeTab !== 'live') return;
    let animId = 0;
    let tick = 0;
    const renderLoop = () => {
      const canvas = liveCanvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          tick += 0.35;
          const isBroken = currentRun?.status === 'BLOCK';
          drawSwampScene(ctx, canvas.width, canvas.height, Boolean(isBroken), tick, camOffset);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
          ctx.fillRect(10, 10, 325, 44);
          ctx.fillStyle = '#f1f5f9';
          ctx.font = '11px monospace';
          ctx.fillText(
            `GPU Stream (${config?.mode === 'gcp' ? 'GCP Live' : 'Sandbox'}) • ${currentRun?.buildId || buildInput}`,
            18,
            28
          );
          ctx.fillStyle = '#94a3b8';
          ctx.fillText(`Pos: x:${(142 + camOffset * 0.2).toFixed(1)}, y:18.0, z:-89.2`, 18, 45);
        }
      }
      animId = requestAnimationFrame(renderLoop);
    };
    animId = requestAnimationFrame(renderLoop);
    return () => cancelAnimationFrame(animId);
  }, [activeTab, camOffset, currentRun, config, buildInput]);

  if (moduleKey === 'framegate-admin-page') {
    return <AdminConfigView />;
  }

  if (moduleKey === 'framegate-confluence-macro') {
    return <ConfluenceMacroView />;
  }

  if (loading) {
    return <div className="fg-card">Ładowanie kontekstu Jiry, progów SLA z Confluence i Agenta GPU...</div>;
  }

  const handlePreviewPlan = async () => {
    try {
      const res = await callBackend<{ plan: GpuExecutionPlan }>('previewIntentPlan', {
        issueKey,
        buildId: buildInput,
        intent: intentText,
      });
      setPreviewPlan(res.plan);
      setShowPlanDrawer(true);
    } catch (err) {
      setStatusMsg(`Błąd planowania: ${(err as Error).message}`);
    }
  };

  const handleTriggerRun = async () => {
    setRunning(true);
    setStatusMsg('');
    try {
      const res = await callBackend<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[] }>(
        'triggerGpuRun',
        {
          issueKey,
          buildId: buildInput,
          intent: intentText,
          originSurface: 'jira',
        }
      );
      setRuns(res.runs);
      setSelectedRunId(res.run.runId);
      setPreviewPlan(res.run.plan || null);
      if (res.run.plan?.workloadKind === 'cuda-compute' || res.run.plan?.workloadKind === 'video-flythrough') {
        setActiveTab('artifacts');
      }
      setStatusMsg(
        res.run.mode === 'gcp'
          ? `Agent uruchomił maszynę Spot GPU (${res.run.vmInstanceName})!`
          : `Agent wykonał plan dla ${res.run.buildId}, zebrał artefakty i opublikował werdykt.`
      );
    } catch (err) {
      setStatusMsg(`Błąd uruchomienia: ${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  const handleCaptureBug = async () => {
    setStatusMsg('Tworzenie sub-taska w Jirze...');
    try {
      const res = await callBackend<{ createdKey: string; summary: string }>('capturePlaytestBug', {
        issueKey,
        buildId: currentRun?.buildId || buildInput,
        sceneName,
        coordinates: `x:${(142 + camOffset * 0.2).toFixed(1)}, y:18.0, z:-89.2`,
        observedFps: Math.round(currentRun?.avgFps || 28),
        note: bugNote,
      });
      setStatusMsg(`Utworzono zgłoszenie w Jirze: ${res.createdKey}`);
    } catch (err) {
      setStatusMsg(`Nie udało się utworzyć sub-taska: ${(err as Error).message}`);
    }
  };

  return (
    <div className="fg-shell">
      {/* Agentic Natural Language Intent Composer & Context Header */}
      <div className="fg-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="fg-row">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>🤖 FrameGate Agentic GPU • {sceneName}</strong>
              <span className="fg-badge fg-badge-run">
                {config?.mode === 'gcp' ? 'LIVE GCP GPU + GEMINI' : 'DEMO SANDBOX'}
              </span>
              {currentRun && (
                <span
                  className={`fg-badge ${
                    currentRun.status === 'SHIP'
                      ? 'fg-badge-ship'
                      : currentRun.status === 'BLOCK'
                      ? 'fg-badge-block'
                      : 'fg-badge-run'
                  }`}
                >
                  {currentRun.status === 'SHIP'
                    ? 'GATE: SHIP WITH CONFIDENCE'
                    : currentRun.status === 'BLOCK'
                    ? 'GATE: BLOCK RELEASE / PR'
                    : 'RUNNING ON GPU'}
                </span>
              )}
            </div>
            {sla && (
              <div style={{ color: 'var(--fg-muted)', fontSize: 12, marginTop: 4 }}>
                Kontekst SLA ({sla.sourceTitle}): min. <strong>{sla.minAvgFps} FPS</strong> • 1% low{' '}
                <strong>{sla.minOnePercentLowFps} FPS</strong> • max VRAM <strong>{sla.maxVramGb} GB</strong> @{' '}
                {sla.resolution}
              </div>
            )}
          </div>
          {runs.length > 1 && (
            <select
              className="fg-select"
              style={{ width: 215 }}
              value={currentRun?.runId || ''}
              onChange={(e) => {
                setSelectedRunId(e.target.value);
                setPreviewPlan(null);
              }}
            >
              {runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.buildId} • {r.status} ({r.plan?.workloadKind || 'gpu'})
                </option>
              ))}
            </select>
          )}
        </div>

        {/* NL Intent Box */}
        <div>
          <label className="fg-kpi-label">
            Intencja w języku naturalnym (Agent sam dobierze paczkę, komendę VM, artefakty i docelowe surfaces):
          </label>
          <textarea
            rows={2}
            className="fg-textarea"
            value={intentText}
            onChange={(e) => setIntentText(e.target.value)}
            placeholder="Np. Odpal build-142 na karcie L4, nagraj 6s wideo przelotu kamery, policz FPS/VRAM i wystaw check na PR..."
          />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {INTENT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="fg-btn"
                style={{ fontSize: 11, padding: '4px 8px' }}
                onClick={() => {
                  setIntentText(preset.intent);
                  setBuildInput(preset.buildId);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="fg-row">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="fg-btn" onClick={handlePreviewPlan}>
              🧠 Podgląd planu Agenta
            </button>
            <button
              type="button"
              className="fg-btn fg-btn-primary"
              onClick={handleTriggerRun}
              disabled={running}
            >
              {running ? 'Orkiestracja VM GPU...' : '⚡ Wykonaj intencję na Cloud GPU'}
            </button>
          </div>
          {statusMsg && <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{statusMsg}</span>}
        </div>

        {/* Collapsible Synthesized Execution Plan */}
        {(showPlanDrawer || displayedPlan) && displayedPlan && (
          <div
            style={{
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--fg-border)',
              background: 'var(--fg-surface)',
              fontSize: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div className="fg-row">
              <strong>
                📋 Plan Wykonania Agenta ({displayedPlan.workloadKind} • środowisko:{' '}
                {displayedPlan.packaging.detectedRuntime})
              </strong>
              <button
                type="button"
                className="fg-btn"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={() => setShowPlanDrawer(!showPlanDrawer)}
              >
                {showPlanDrawer ? 'Zwiń szczegóły' : 'Rozwiń szczegóły'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className="fg-badge fg-badge-run">
                Źródło: {displayedPlan.packaging.sourceRef}
              </span>
              <span className="fg-badge fg-badge-run">
                Artefakty: {displayedPlan.requestedArtifacts.join(', ')}
              </span>
              <span className="fg-badge fg-badge-ship">
                Surfaces: {displayedPlan.deliveryTargets.join(', ')}
              </span>
            </div>
            {showPlanDrawer && (
              <>
                <div style={{ fontFamily: 'monospace', fontSize: 11, opacity: 0.9 }}>
                  $ {displayedPlan.packaging.entrypointCommand}
                </div>
                <div style={{ color: 'var(--fg-muted)' }}>
                  <strong>Obliczane wielkości:</strong> {displayedPlan.calculations.join(' • ')}
                </div>
              </>
            )}
          </div>
        )}

        {/* Navigation Tabs */}
        <div
          className="fg-row"
          style={{ paddingTop: 8, borderTop: '1px solid var(--fg-border)' }}
        >
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              className={`fg-btn ${activeTab === 'bench' ? 'fg-btn-primary' : ''}`}
              onClick={() => setActiveTab('bench')}
            >
              🖼️ Screenshot Diff & Wykres SLA
            </button>
            <button
              className={`fg-btn ${activeTab === 'artifacts' ? 'fg-btn-primary' : ''}`}
              onClick={() => setActiveTab('artifacts')}
            >
              📦 Artefakty Agenta ({currentRun?.artifacts?.length || 0}) — Wideo / Obliczenia / Logi
            </button>
            <button
              className={`fg-btn ${activeTab === 'live' ? 'fg-btn-primary' : ''}`}
              onClick={() => setActiveTab('live')}
            >
              🎮 Playtest & 1-Click Bug Sub-task
            </button>
          </div>
        </div>
      </div>

      {/* Tab 1: Screenshot Diff & FPS Telemetry */}
      {activeTab === 'bench' && currentRun && (
        <div className="fg-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="fg-grid-4">
            <div className="fg-kpi">
              <div className="fg-kpi-label">Średnie FPS</div>
              <div
                className="fg-kpi-value"
                style={{ color: currentRun.status === 'SHIP' ? '#22c55e' : '#f87171' }}
              >
                {currentRun.avgFps.toFixed(1)} FPS
              </div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">1% Low FPS</div>
              <div className="fg-kpi-value">{currentRun.onePercentLowFps.toFixed(1)} FPS</div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">Szczytowe VRAM</div>
              <div className="fg-kpi-value">{currentRun.peakVramGb.toFixed(1)} GB</div>
            </div>
            <div className="fg-kpi">
              <div className="fg-kpi-label">Koszt runu / Status VM</div>
              <div className="fg-kpi-value">
                ${currentRun.estimatedCostUsd.toFixed(3)} • {currentRun.vmTerminated ? 'OFF' : 'ON'}
              </div>
            </div>
          </div>

          <div>
            <div className="fg-row" style={{ marginBottom: 6 }}>
              <span className="fg-kpi-label">Porównanie klatki z GPU (Suwak Before / After):</span>
              <input
                type="range"
                min={5}
                max={95}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                style={{ width: 160 }}
              />
            </div>
            <canvas ref={compCanvasRef} width={720} height={195} className="fg-canvas" />
          </div>

          <div>
            <div className="fg-kpi-label" style={{ marginBottom: 6 }}>
              Przebieg klatek FPS w czasie (przerywana linia = próg SLA z Confluence):
            </div>
            <canvas ref={fpsCanvasRef} width={720} height={105} className="fg-canvas" />
          </div>

          <div
            style={{
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--fg-border)',
              background: 'var(--fg-surface)',
              fontSize: 12,
            }}
          >
            <strong>🤖 Werdykt Bramki (Jira Workflow + Bitbucket PR):</strong> {currentRun.summary}
          </div>
        </div>
      )}

      {/* Tab 2: Multi-Modal Agent Artifacts (Screenshots, Video, CUDA Compute Metrics, Logs) */}
      {activeTab === 'artifacts' && currentRun && (
        <div className="fg-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>
            Zebrane wyniki dla intencji: <em>„{currentRun.intent || 'Weryfikacja GPU'}”</em>
          </strong>

          {currentRun.computeResults && (
            <div className="fg-grid-4">
              {Object.entries(currentRun.computeResults).map(([k, v]) => (
                <div key={k} className="fg-kpi">
                  <div className="fg-kpi-label">{k}</div>
                  <div className="fg-kpi-value">{String(v)}</div>
                </div>
              ))}
            </div>
          )}

          {(currentRun.artifacts || []).map((art, idx) => (
            <div
              key={`${art.kind}-${idx}`}
              style={{
                padding: 10,
                borderRadius: 8,
                border: '1px solid var(--fg-border)',
                background: 'var(--fg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div className="fg-row">
                <strong>{art.title}</strong>
                <span className="fg-badge fg-badge-run">
                  {art.kind.toUpperCase()} • {art.mimeType}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{art.description}</div>
              {art.metrics && (
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11, marginTop: 4 }}>
                  {Object.entries(art.metrics).map(([mk, mv]) => (
                    <span key={mk}>
                      <strong>{mk}:</strong> {String(mv)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tab 3: Interactive Playtest & 1-Click Bug Sub-task */}
      {activeTab === 'live' && (
        <div className="fg-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <canvas
            ref={liveCanvasRef}
            width={720}
            height={230}
            className="fg-canvas"
            style={{ cursor: 'crosshair' }}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const rel = (e.clientX - rect.left) / rect.width - 0.5;
              setCamOffset((prev) => prev + rel * 90);
            }}
          />
          <div className="fg-row">
            <input
              className="fg-input"
              style={{ flex: 1, minWidth: 220 }}
              value={bugNote}
              onChange={(e) => setBugNote(e.target.value)}
              placeholder="Opisz zauważony błąd graficzny / spadek FPS..."
            />
            <button className="fg-btn fg-btn-primary" onClick={handleCaptureBug}>
              📸 Złap Buga jako Sub-task w Jirze
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
