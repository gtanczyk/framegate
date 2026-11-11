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
}

interface GpuBenchmarkRun {
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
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

function drawSwampScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  isBroken: boolean,
  phase: number,
  camShift: number
) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.58);
  sky.addColorStop(0, isBroken ? '#1e1028' : '#0b192c');
  sky.addColorStop(1, isBroken ? '#3b1c4a' : '#1d4d4f');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.58);

  const moonX = w * 0.72 + camShift * 0.3;
  const moonY = h * 0.24;
  const glow = ctx.createRadialGradient(moonX, moonY, 4, moonX, moonY, isBroken ? 45 : 90);
  glow.addColorStop(0, isBroken ? 'rgba(255, 0, 220, 0.85)' : 'rgba(167, 243, 208, 0.85)');
  glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#0f2429';
  for (let i = -2; i < 14; i++) {
    const tx = ((i * 66 + camShift * 0.5) % (w + 120)) - 40;
    const th = 38 + (i % 3) * 16;
    ctx.beginPath();
    ctx.moveTo(tx, h * 0.58);
    ctx.lineTo(tx + 17, h * 0.58 - th);
    ctx.lineTo(tx + 34, h * 0.58);
    ctx.fill();
  }

  if (isBroken) {
    const tile = 16;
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
        <div className="fg-row" style={{ marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>FrameGate — Konfiguracja Cloud GPU (GCP)</h2>
            <div style={{ color: 'var(--fg-muted)', marginTop: 2 }}>
              Przełączaj między trybem Demo Sandbox (zero-config) a prawdziwymi maszynami Spot GPU na Google Cloud.
            </div>
          </div>
          <span className="fg-badge fg-badge-ship">
            Zużycie sprintu: ${spend.toFixed(3)} / ${config.sprintBudgetUsd.toFixed(2)}
          </span>
        </div>

        <div className="fg-grid-4" style={{ marginBottom: 12 }}>
          <div>
            <label className="fg-kpi-label">Tryb wykonywania</label>
            <select
              className="fg-select"
              value={config.mode}
              onChange={(e) => setConfig({ ...config, mode: e.target.value as 'sandbox' | 'gcp' })}
            >
              <option value="sandbox">Demo Sandbox Mode (Domyślny / Sędziowie)</option>
              <option value="gcp">Live GCP GPU Mode (Compute Engine Spot VM)</option>
            </select>
          </div>

          <div>
            <label className="fg-kpi-label">GCP Project ID</label>
            <input
              className="fg-input"
              placeholder="np. framegate-gpu-2026"
              value={config.gcpProjectId}
              onChange={(e) => setConfig({ ...config, gcpProjectId: e.target.value })}
            />
          </div>

          <div>
            <label className="fg-kpi-label">Strefa GCP (GPU Zone)</label>
            <input
              className="fg-input"
              value={config.gcpZone}
              onChange={(e) => setConfig({ ...config, gcpZone: e.target.value })}
            />
          </div>

          <div>
            <label className="fg-kpi-label">Profil maszyny i GPU</label>
            <select
              className="fg-select"
              value={config.machineType}
              onChange={(e) => {
                const m = e.target.value as 'g2-standard-4' | 'n1-standard-4';
                setConfig({
                  ...config,
                  machineType: m,
                  gpuType: m === 'g2-standard-4' ? 'nvidia-l4' : 'nvidia-tesla-t4',
                });
              }}
            >
              <option value="g2-standard-4">g2-standard-4 (NVIDIA L4 • 24 GB VRAM)</option>
              <option value="n1-standard-4">n1-standard-4 (NVIDIA T4 • 16 GB VRAM)</option>
            </select>
          </div>
        </div>

        <div className="fg-grid-4" style={{ marginBottom: 12 }}>
          <div style={{ gridColumn: 'span 2' }}>
            <label className="fg-kpi-label">Obraz kontenera Docker (Vulkan + Godot 4 + Telemetry)</label>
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
            Klucz GCP Service Account JSON (zapisywany w zaszyfrowanym `@forge/kvs` Secret Store — status:{' '}
            <strong>{config.hasServiceAccountSecret ? 'SKONFIGUROWANY' : 'BRAK'}</strong>)
          </label>
          <textarea
            rows={4}
            className="fg-textarea"
            placeholder='Wklej zawartość pliku service-account.json, aby zaktualizować sekret...'
            value={saJson}
            onChange={(e) => setSaJson(e.target.value)}
          />
        </div>

        <div style={{ marginBottom: 12 }}>
          <label className="fg-kpi-label">Forge Webtrigger Callback URL (automatycznie przekazywany do VMki GCP)</label>
          <input className="fg-input" readOnly value={config.webtriggerUrl || ''} />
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

export function App() {
  const [moduleKey, setModuleKey] = useState<string>('framegate-issue-panel');
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [activeTab, setActiveTab] = useState<'bench' | 'live'>('bench');
  const [issueKey, setIssueKey] = useState('GAME-142');
  const [sceneName, setSceneName] = useState('Mroczne Bagna');
  const [sla, setSla] = useState<PerformanceSla | null>(null);
  const [config, setConfig] = useState<GpuConfig | null>(null);
  const [runs, setRuns] = useState<GpuBenchmarkRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [buildInput, setBuildInput] = useState('build-142');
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
        if (ctx?.moduleKey === 'framegate-admin-page') {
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
        }
      } catch (err) {
        setStatusMsg(`Tryb podglądu lokalnego (${(err as Error).message})`);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const currentRun = runs.find((r) => r.runId === selectedRunId) || runs[0];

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

    const pts = currentRun.fpsSeries.length > 1 ? currentRun.fpsSeries : [currentRun.avgFps, currentRun.avgFps];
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
          ctx.fillRect(10, 10, 310, 44);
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

  if (loading) {
    return <div className="fg-card">Ładowanie kontekstu Jiry, progów SLA z Confluence i historii GPU...</div>;
  }

  const handleTriggerRun = async () => {
    setRunning(true);
    setStatusMsg('');
    try {
      const res = await callBackend<{ run: GpuBenchmarkRun; runs: GpuBenchmarkRun[] }>('triggerGpuRun', {
        issueKey,
        buildId: buildInput,
      });
      setRuns(res.runs);
      setSelectedRunId(res.run.runId);
      setStatusMsg(
        res.run.mode === 'gcp'
          ? `Zlecono start maszyny Spot GPU (${res.run.vmInstanceName})!`
          : `Zakończono weryfikację ${res.run.buildId} i dodano raport w komentarzu Jiry.`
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
      {/* Top Control & Context Bar */}
      <div className="fg-card">
        <div className="fg-row">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong>Scena: {sceneName}</strong>
              <span className="fg-badge fg-badge-run">
                {config?.mode === 'gcp' ? 'LIVE GCP GPU' : 'DEMO SANDBOX'}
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
                    ? 'SHIP WITH CONFIDENCE'
                    : currentRun.status === 'BLOCK'
                    ? 'BLOCK RELEASE'
                    : 'RUNNING ON GPU'}
                </span>
              )}
            </div>
            {sla && (
              <div style={{ color: 'var(--fg-muted)', fontSize: 12, marginTop: 4 }}>
                SLA ({sla.sourceTitle}): min. <strong>{sla.minAvgFps} FPS</strong> • 1% low{' '}
                <strong>{sla.minOnePercentLowFps} FPS</strong> • max VRAM <strong>{sla.maxVramGb} GB</strong> @{' '}
                {sla.resolution}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              className="fg-select"
              style={{ width: 195 }}
              value={buildInput}
              onChange={(e) => {
                setBuildInput(e.target.value);
                const existing = runs.find((r) => r.buildId === e.target.value);
                if (existing) setSelectedRunId(existing.runId);
              }}
            >
              <option value="build-142">build-142 (Vulkan Fix • PR)</option>
              <option value="build-141">build-141 (Shader Glitch)</option>
            </select>
            <button className="fg-btn fg-btn-primary" onClick={handleTriggerRun} disabled={running}>
              {running ? 'Uruchamianie GPU...' : '⚡ Testuj na GPU'}
            </button>
          </div>
        </div>

        <div className="fg-row" style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--fg-border)' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className={`fg-btn ${activeTab === 'bench' ? 'fg-btn-primary' : ''}`}
              onClick={() => setActiveTab('bench')}
            >
              📊 Auto-Benchmark & Klatki GPU
            </button>
            <button
              className={`fg-btn ${activeTab === 'live' ? 'fg-btn-primary' : ''}`}
              onClick={() => setActiveTab('live')}
            >
              🎮 Playtest & 1-Click Bug Capture
            </button>
          </div>
          {statusMsg && <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{statusMsg}</span>}
        </div>
      </div>

      {/* Main Content */}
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
            <strong>🤖 Werdykt FrameGate:</strong> {currentRun.summary}
          </div>
        </div>
      )}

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
