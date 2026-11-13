import React, { useEffect, useState } from 'react';
import { callBackend, GpuBenchmarkRun, PerformanceSla, RunEvidence } from '../uiTypes';

interface RealRunEvidenceViewProps {
  run: GpuBenchmarkRun;
  sla: PerformanceSla | null;
}

/**
 * Evidence of a run executed on a real GPU VM. Renders only what the runner reported:
 * the recorded clip, the measured FPS series, workload metrics, what was measured and the
 * runner console. Nothing here is generated in the browser.
 */
export function RealRunEvidenceView({ run, sla }: RealRunEvidenceViewProps) {
  const [evidence, setEvidence] = useState<RunEvidence>({});
  const hasVideo = (run.artifacts || []).some((a) => a.kind === 'video' && a.jiraAttachmentId);

  useEffect(() => {
    let cancelled = false;
    setEvidence({});
    if (!hasVideo) return;
    callBackend<{ evidence: RunEvidence }>('getRunEvidence', { issueKey: run.issueKey, runId: run.runId })
      .then((res) => {
        if (!cancelled) setEvidence(res.evidence || {});
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [run.runId, run.issueKey, hasVideo]);

  const series = run.fpsSeries || [];
  const maxFps = Math.max(1, ...series, sla?.minAvgFps ?? 0) * 1.1;
  const w = 640;
  const h = 120;
  const points = series
    .map((fps, i) => `${((i / Math.max(1, series.length - 1)) * w).toFixed(1)},${(h - (fps / maxFps) * h).toFixed(1)}`)
    .join(' ');
  const slaY = sla ? h - (sla.minAvgFps / maxFps) * h : null;

  const measurement = Object.entries(run.measurement || {}).filter(
    ([, v]) => v !== null && v !== undefined && v !== ''
  );
  const compute = Object.entries(run.computeResults || {});

  return (
    <div className="fg-viewport-wrap" style={{ display: 'grid', gap: 10, padding: 10 }}>
      {run.error && (
        <div className="fg-pill fg-pill-fail" style={{ whiteSpace: 'normal', padding: '6px 10px' }}>
          Run failed: {run.error}
        </div>
      )}

      {evidence.video && (
        <div>
          <div className="fg-metric-label">Recorded on the GPU VM (Godot Movie Maker)</div>
          <video controls src={evidence.video} style={{ width: '100%', borderRadius: 6 }} />
        </div>
      )}

      {series.length > 1 && (
        <div>
          <div className="fg-metric-label">
            Measured frame rate over the run ({series.length} buckets, avg {run.avgFps.toFixed(1)} FPS, 1% low{' '}
            {run.onePercentLowFps.toFixed(1)} FPS)
          </div>
          <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 120 }} preserveAspectRatio="none">
            {slaY !== null && (
              <line x1={0} x2={w} y1={slaY} y2={slaY} stroke="var(--fail-fg)" strokeDasharray="4 4" strokeWidth={1} />
            )}
            <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth={2} />
          </svg>
        </div>
      )}

      {(run.videoEvents || []).length > 0 && (
        <div className="fg-cluster" style={{ flexWrap: 'wrap' }}>
          {(run.videoEvents || []).map((ev, i) => (
            <span key={i} className={`fg-pill mono ${ev.severity === 'spike' ? 'fg-pill-fail' : ''}`}>
              {ev.timeSec.toFixed(2)}s · {ev.label}
            </span>
          ))}
        </div>
      )}

      {compute.length > 0 && (
        <div>
          <div className="fg-metric-label">Workload metrics (emitted by the repository script)</div>
          <div className="fg-cluster" style={{ flexWrap: 'wrap' }}>
            {compute.map(([k, v]) => (
              <span key={k} className="fg-pill mono">
                {k}: {String(v)}
              </span>
            ))}
          </div>
        </div>
      )}

      {(measurement.length > 0 || run.baseline) && (
        <div>
          <div className="fg-metric-label">What was measured</div>
          <div className="fg-cluster" style={{ flexWrap: 'wrap' }}>
            {measurement.map(([k, v]) => (
              <span key={k} className="fg-pill mono">
                {k}: {String(v)}
              </span>
            ))}
            {run.baseline && (
              <span className="fg-pill mono">
                baseline {run.baseline.ref}: {run.baseline.avgFps ?? 'n/a'} FPS avg
              </span>
            )}
          </div>
        </div>
      )}

      {(run.consoleLines || []).length > 0 && (
        <pre className="fg-console mono" style={{ maxHeight: 220, overflow: 'auto' }}>
          {(run.consoleLines || []).join('\n')}
        </pre>
      )}
    </div>
  );
}
