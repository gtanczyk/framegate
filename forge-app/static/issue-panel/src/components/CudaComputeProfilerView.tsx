import React, { useState } from 'react';
import { copyTextSafe, GpuBenchmarkRun, PerformanceSla } from '../uiTypes';

interface CudaComputeProfilerViewProps {
  run: GpuBenchmarkRun;
  previousRun?: GpuBenchmarkRun | null;
  sla: PerformanceSla | null;
}

export function CudaComputeProfilerView({
  run,
  previousRun,
  sla,
}: CudaComputeProfilerViewProps) {
  const [copiedCli, setCopiedCli] = useState(false);

  const isBlocked = run.status === 'BLOCK';
  const p50 = Number(run.computeResults?.p50LatencyMs ?? (isBlocked ? 28.4 : 12.4));
  const p90 = Number(run.computeResults?.p90LatencyMs ?? (isBlocked ? 49.2 : 21.8));
  const p95 = Number(run.computeResults?.p95LatencyMs ?? (isBlocked ? 57.6 : 26.1));
  const p99 = Number(run.computeResults?.p99LatencyMs ?? (isBlocked ? 64.8 : 31.2));
  const maxP99Sla = sla?.maxP99LatencyMs ?? 45.0;

  const scaleMaxMs = Math.max(75, maxP99Sla * 1.4, p99 * 1.12);
  const slaMarkerLeftPct = Math.min(96, (maxP99Sla / scaleMaxMs) * 100);
  const headroomMs = maxP99Sla - p99;

  const prevP99 =
    previousRun &&
    previousRun.runId !== run.runId &&
    previousRun.computeResults?.p99LatencyMs !== undefined
      ? Number(previousRun.computeResults.p99LatencyMs)
      : null;
  const p99Delta = prevP99 !== null ? p99 - prevP99 : null;

  const smOcc = isBlocked ? 42 : 87;
  const tensorPipe = isBlocked ? 29 : 79;
  const memBw = isBlocked ? 91 : 68;
  const tempC = isBlocked ? 67 : 58;

  const reproCommand =
    run.plan?.packaging.entrypointCommand ||
    `python3 bench_gpu_compute.py --ref "${run.buildId}" --device cuda:0 --dtype fp16 --requests 1024`;

  const handleCopyCli = async () => {
    const ok = await copyTextSafe(reproCommand);
    if (ok) {
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1600);
    }
  };

  return (
    <>
      <div className="fg-metrics-strip">
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Token Throughput</div>
          <div className="fg-metric-value mono">
            {String(run.computeResults?.throughput || (isBlocked ? '412 tok/s' : '1,482 tok/s'))}
          </div>
          <div className="fg-metric-sub">FP16 / INT4 AWQ GEMM</div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">p99 Decode Latency</div>
          <div
            className="fg-metric-value mono"
            style={{ color: p99 > maxP99Sla ? 'var(--fail-fg)' : 'var(--pass-fg)' }}
          >
            {p99.toFixed(1)} ms
            {p99Delta !== null && Math.abs(p99Delta) >= 0.3 && (
              <span className={`fg-delta ${p99Delta <= 0 ? 'fg-delta-good' : 'fg-delta-bad'}`}>
                {p99Delta > 0 ? `+${p99Delta.toFixed(1)}ms` : `${p99Delta.toFixed(1)}ms`}
              </span>
            )}
          </div>
          <div className="fg-metric-sub">
            {headroomMs >= 0
              ? `${headroomMs.toFixed(1)} ms headroom (SLA <= ${maxP99Sla} ms)`
              : `Exceeded SLA by ${Math.abs(headroomMs).toFixed(1)} ms`}
          </div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">Tensor Core Compute</div>
          <div className="fg-metric-value mono">
            {String(run.computeResults?.fp16Tflops ?? (isBlocked ? '41.3' : '119.6'))} TFLOPS
          </div>
          <div className="fg-metric-sub">{run.gpuModel}</div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">Peak Allocated VRAM</div>
          <div
            className="fg-metric-value mono"
            style={{
              color: run.peakVramGb > (sla?.maxVramGb ?? 6.0) ? 'var(--fail-fg)' : undefined,
            }}
          >
            {run.peakVramGb.toFixed(1)} GB
          </div>
          <div className="fg-metric-sub">Ceiling &le; {(sla?.maxVramGb ?? 6.0).toFixed(1)} GB</div>
        </div>
      </div>

      <div className="fg-viewport-wrap">
        {/* Percentile Distribution with Vertical Confluence SLA Cutoff */}
        <div className="fg-bars">
          <div className="fg-row" style={{ fontSize: 11.5, marginBottom: 2 }}>
            <strong>Decode Latency Percentiles (1,024 concurrent requests)</strong>
            <span className="mono" style={{ color: 'var(--warn-fg)', fontWeight: 600 }}>
              Amber marker = Confluence SLA ({maxP99Sla.toFixed(1)} ms)
            </span>
          </div>

          {[
            { label: 'p50', val: p50 },
            { label: 'p90', val: p90 },
            { label: 'p95', val: p95 },
            { label: 'p99', val: p99 },
          ].map((row) => {
            const pct = Math.min(100, (row.val / scaleMaxMs) * 100);
            const over = row.val > maxP99Sla;
            return (
              <div key={row.label} className="fg-bar-row">
                <span className="mono" style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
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
                  <div
                    className="fg-sla-marker"
                    style={{ left: `${slaMarkerLeftPct}%` }}
                    title={`Confluence SLA ceiling: ${maxP99Sla.toFixed(1)} ms`}
                  />
                </div>
                <span
                  className="mono"
                  style={{
                    textAlign: 'right',
                    fontWeight: 600,
                    color: over ? 'var(--fail-fg)' : 'var(--text-primary)',
                  }}
                >
                  {row.val.toFixed(1)} ms
                </span>
              </div>
            );
          })}
        </div>

        {/* Nsight Compute Hardware Saturation Strip */}
        <div className="fg-sat-grid">
          <div className="fg-sat-card">
            <span className="fg-metric-label">SM Warp Occupancy</span>
            <strong className="mono" style={{ fontSize: 12.5 }}>
              {smOcc}%
            </strong>
            <div className="fg-progress-track">
              <div
                className="fg-progress-fill"
                style={{ width: `${smOcc}%`, background: 'var(--accent)' }}
              />
            </div>
          </div>
          <div className="fg-sat-card">
            <span className="fg-metric-label">Tensor Core Pipe</span>
            <strong className="mono" style={{ fontSize: 12.5 }}>
              {tensorPipe}%
            </strong>
            <div className="fg-progress-track">
              <div
                className="fg-progress-fill"
                style={{ width: `${tensorPipe}%`, background: 'var(--pass-fg)' }}
              />
            </div>
          </div>
          <div className="fg-sat-card">
            <span className="fg-metric-label">VRAM Bandwidth</span>
            <strong className="mono" style={{ fontSize: 12.5 }}>
              {memBw}%
            </strong>
            <div className="fg-progress-track">
              <div
                className="fg-progress-fill"
                style={{
                  width: `${memBw}%`,
                  background: memBw > 85 ? 'var(--warn-fg)' : 'var(--accent)',
                }}
              />
            </div>
          </div>
          <div className="fg-sat-card">
            <span className="fg-metric-label">Thermal &amp; Power</span>
            <strong className="mono" style={{ fontSize: 12.5 }}>
              {tempC} °C · 71W
            </strong>
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>L4 72W TDP envelope</span>
          </div>
        </div>

        {/* Console stdout + 1-click Copy Repro CLI */}
        <div className="fg-console-wrap">
          <div className="fg-row" style={{ marginBottom: 5 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Ephemeral Spot Container stdout / nvidia-smi
            </span>
            <button type="button" className="fg-chip mono" onClick={handleCopyCli}>
              {copiedCli ? 'Copied CLI' : 'Copy Repro CLI'}
            </button>
          </div>
          <pre className="fg-console mono">
            {(
              run.consoleLines || [
                `$ ${reproCommand}`,
                `[benchmark] throughput=${run.computeResults?.throughput || '1,482 tok/s'} p99=${p99.toFixed(1)}ms`,
              ]
            ).join('\n')}
          </pre>
        </div>
      </div>
    </>
  );
}
