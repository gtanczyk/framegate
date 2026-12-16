import React, { useEffect, useRef, useState } from 'react';
import {
  callBackend,
  GpuBenchmarkRun,
  PerformanceSla,
  PinAnnotation,
  RunEvidence,
} from '../uiTypes';

type DiffMode = 'wipe' | 'heatmap' | 'onion' | 'side';

interface VisualDiffInspectorProps {
  run: GpuBenchmarkRun;
  previousRun?: GpuBenchmarkRun | null;
  sceneName: string;
  sla: PerformanceSla | null;
  onPinDefect: (coords: string, summary: string) => void;
}

export function VisualDiffInspector({
  run,
  previousRun,
  sceneName,
  sla,
  onPinDefect,
}: VisualDiffInspectorProps) {
  const [mode, setMode] = useState<DiffMode>('wipe');
  const [splitPct, setSplitPct] = useState(52);
  const [onionAlpha, setOnionAlpha] = useState(55);
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [pins, setPins] = useState<PinAnnotation[]>([]);
  const [hoverPos, setHoverPos] = useState<{ xPct: number; yPct: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [heatmapStats, setHeatmapStats] = useState<{ hotPct: number; maxDelta: number } | null>(
    null
  );

  const stageRef = useRef<HTMLDivElement | null>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [evidence, setEvidence] = useState<RunEvidence>({});
  const [evidenceState, setEvidenceState] = useState<'idle' | 'loading' | 'ready'>('idle');

  const isBlocked = run.status === 'BLOCK';
  // Evaluation Sandbox runs execute nothing: they show stock illustration frames, clearly labelled.
  const isSimulated = run.mode === 'sandbox' || run.simulated === true;
  const hasRealScreens = (run.artifacts || []).some(
    (a) => a.kind === 'screenshots' && a.role && a.jiraAttachmentId
  );

  // Load the real renders captured on the GPU VM (stored as Jira attachments).
  useEffect(() => {
    let cancelled = false;
    setEvidence({});
    if (isSimulated || !hasRealScreens) {
      setEvidenceState('idle');
      return;
    }
    setEvidenceState('loading');
    callBackend<{ evidence: RunEvidence }>('getRunEvidence', {
      issueKey: run.issueKey,
      runId: run.runId,
    })
      .then((res) => {
        if (!cancelled) {
          setEvidence(res.evidence || {});
          setEvidenceState('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setEvidenceState('ready');
      });
    return () => {
      cancelled = true;
    };
  }, [run.runId, run.issueKey, isSimulated, hasRealScreens]);

  const baselineRef = run.baseline?.ref || run.renderDiff?.baselineRef || 'main';
  const realCandidate = evidence.candidate;
  const realBaseline = evidence.baseline || evidence.candidate;
  const realDiff = evidence.diff;
  const hasBaselineRender = Boolean(evidence.baseline);
  const captureW = run.renderDiff?.width ?? 1920;
  const captureH = run.renderDiff?.height ?? 1080;

  // Sandbox: the baseline is the clean frame; only a blocked run shows the broken candidate, so
  // a passing run's heatmap agrees with its near-zero simulated diff.
  const leftRenderSrc = isSimulated ? './renders/harbor-clean.jpg' : realBaseline || '';
  const rightRenderSrc = isSimulated
    ? isBlocked
      ? './renders/harbor-broken.jpg'
      : './renders/harbor-clean.jpg'
    : realCandidate || '';
  const leftLabel = isSimulated
    ? 'SIMULATED · illustration only'
    : hasBaselineRender
      ? `BASELINE · ${baselineRef}`
      : 'NO BASELINE RENDER';
  const rightLabel = isSimulated
    ? `SIMULATED · ${run.buildId}`
    : `CANDIDATE · ${run.buildId}${run.renderDiff?.frame !== undefined ? ` · frame ${run.renderDiff.frame}` : ''}`;
  const noRenders = !isSimulated && !rightRenderSrc;

  // Compute real pixel-by-pixel delta heatmap onto HTML5 canvas
  useEffect(() => {
    if (mode !== 'heatmap' || realDiff || !leftRenderSrc || !rightRenderSrc) return;
    let cancelled = false;

    const imgA = new Image();
    const imgB = new Image();
    if (leftRenderSrc.startsWith('http')) imgA.crossOrigin = 'anonymous';
    if (rightRenderSrc.startsWith('http')) imgB.crossOrigin = 'anonymous';

    let loaded = 0;
    const tryCompute = () => {
      loaded += 1;
      if (loaded < 2 || cancelled) return;
      const canvas = heatmapCanvasRef.current;
      if (!canvas) return;
      const w = 640;
      const h = 360;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const offA = document.createElement('canvas');
      const offB = document.createElement('canvas');
      offA.width = w;
      offA.height = h;
      offB.width = w;
      offB.height = h;
      const ctxA = offA.getContext('2d');
      const ctxB = offB.getContext('2d');
      if (!ctxA || !ctxB) return;

      ctxA.drawImage(imgA, 0, 0, w, h);
      ctxB.drawImage(imgB, 0, 0, w, h);

      try {
        const dataA = ctxA.getImageData(0, 0, w, h).data;
        const dataB = ctxB.getImageData(0, 0, w, h).data;
        const out = ctx.createImageData(w, h);
        const dst = out.data;

        let hotCount = 0;
        let maxD = 0;
        const totalPx = w * h;

        for (let i = 0; i < dataA.length; i += 4) {
          const dr = Math.abs(dataA[i] - dataB[i]);
          const dg = Math.abs(dataA[i + 1] - dataB[i + 1]);
          const db = Math.abs(dataA[i + 2] - dataB[i + 2]);
          const delta = (dr + dg + db) / 3;
          if (delta > maxD) maxD = delta;

          if (delta <= 14) {
            // Desaturated dark architectural silhouette for spatial orientation
            const lum = Math.round(
              (dataB[i] * 0.299 + dataB[i + 1] * 0.587 + dataB[i + 2] * 0.114) * 0.22
            );
            dst[i] = lum;
            dst[i + 1] = Math.min(255, lum + 4);
            dst[i + 2] = Math.min(255, lum + 10);
            dst[i + 3] = 255;
          } else {
            hotCount += 1;
            const norm = Math.min(1, (delta - 14) / 110);
            if (isBlocked) {
              // Regression thermal scale: amber -> crimson -> white hot
              dst[i] = 255;
              dst[i + 1] = norm > 0.7 ? Math.round((norm - 0.7) * 3.3 * 240) : Math.round(norm * 145);
              dst[i + 2] = norm > 0.8 ? Math.round((norm - 0.8) * 5 * 220) : 28;
              dst[i + 3] = 255;
            } else {
              // Verified fix scale: emerald/cyan healed delta highlight
              dst[i] = norm > 0.75 ? Math.round((norm - 0.75) * 4 * 180) : 24;
              dst[i + 1] = Math.min(255, Math.round(165 + norm * 90));
              dst[i + 2] = Math.min(255, Math.round(125 + norm * 110));
              dst[i + 3] = 255;
            }
          }
        }

        ctx.putImageData(out, 0, 0);
        setHeatmapStats({
          hotPct: Number(((hotCount / totalPx) * 100).toFixed(2)),
          maxDelta: Math.round(maxD),
        });
      } catch {
        ctx.drawImage(imgB, 0, 0, w, h);
      }
    };

    imgA.onload = tryCompute;
    imgB.onload = tryCompute;
    imgA.src = leftRenderSrc;
    imgB.src = rightRenderSrc;

    return () => {
      cancelled = true;
    };
  }, [mode, leftRenderSrc, rightRenderSrc, isBlocked, realDiff]);

  const computeRelativeCoords = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const xPct = Math.max(2, Math.min(98, ((clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(2, Math.min(98, ((clientY - rect.top) / rect.height) * 100));
    return { xPct, yPct };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const pos = computeRelativeCoords(e.clientX, e.clientY);
    if (!pos) return;

    if (pinMode) {
      const pxX = Math.round((pos.xPct / 100) * captureW);
      const pxY = Math.round((pos.yPct / 100) * captureH);
      const nextId = pins.length + 1;
      const deltaLabel = isBlocked ? 'Render regression' : 'Reviewed region';
      const newPin: PinAnnotation = {
        id: nextId,
        xPct: pos.xPct,
        yPct: pos.yPct,
        pxX,
        pxY,
        deltaLabel,
      };
      setPins((prev) => [...prev.slice(-3), newPin]);
      onPinDefect(
        `x:${pxX}, y:${pxY} · ${sceneName}`,
        `Render defect pin #${nextId} at (${pxX}, ${pxY}) on ${run.buildId}: ${deltaLabel}`
      );
      setPinMode(false);
      return;
    }

    if (mode === 'wipe') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
      setSplitPct(Number(pos.xPct.toFixed(1)));
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pos = computeRelativeCoords(e.clientX, e.clientY);
    if (!pos) return;
    setHoverPos(pos);
    if (dragging && mode === 'wipe') {
      setSplitPct(Number(pos.xPct.toFixed(1)));
    }
  };

  const handlePointerUp = () => {
    setDragging(false);
  };

  // Run-to-run deltas if a previous run exists on the same issue
  const fpsDelta =
    previousRun && previousRun.runId !== run.runId ? run.avgFps - previousRun.avgFps : null;
  const ssimVal = typeof run.visualDiffPct === 'number' ? run.visualDiffPct : null;
  const prevSsim =
    previousRun && previousRun.runId !== run.runId && typeof previousRun.visualDiffPct === 'number'
      ? previousRun.visualDiffPct
      : null;
  const ssimDelta = prevSsim !== null && ssimVal !== null ? ssimVal - prevSsim : null;
  const maxDiffPct = sla?.maxVisualDiffPct;
  const diffFails = ssimVal !== null && typeof maxDiffPct === 'number' && ssimVal > maxDiffPct;

  const hoverPxX = hoverPos ? Math.round((hoverPos.xPct / 100) * captureW) : 0;
  const hoverPxY = hoverPos ? Math.round((hoverPos.yPct / 100) * captureH) : 0;

  return (
    <>
      <div className="fg-metrics-strip">
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Changed pixels vs {baselineRef}</div>
          <div
            className="fg-metric-value mono"
            style={{
              color: ssimVal === null ? undefined : diffFails ? 'var(--fail-fg)' : 'var(--pass-fg)',
            }}
          >
            {ssimVal === null ? 'n/a' : `${ssimVal.toFixed(2)}%`}
            {ssimDelta !== null && Math.abs(ssimDelta) >= 0.05 && (
              <span className={`fg-delta ${ssimDelta < 0 ? 'fg-delta-good' : 'fg-delta-bad'}`}>
                {ssimDelta > 0 ? `+${ssimDelta.toFixed(1)}%` : `${ssimDelta.toFixed(1)}%`}
              </span>
            )}
          </div>
          <div className="fg-metric-sub">
            {isSimulated
              ? 'Simulated value (sandbox)'
              : run.renderDiff
                ? `SSIM ${run.renderDiff.ssim.toFixed(4)}${typeof maxDiffPct === 'number' ? ` · limit ${maxDiffPct}%` : ''}`
                : 'No baseline render to compare'}
          </div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">Avg Frame Rate</div>
          <div
            className="fg-metric-value mono"
            style={{
              color:
                run.avgFps < (sla?.minAvgFps ?? 60) ? 'var(--fail-fg)' : 'var(--pass-fg)',
            }}
          >
            {run.avgFps.toFixed(1)} FPS
            {fpsDelta !== null && Math.abs(fpsDelta) >= 0.5 && (
              <span className={`fg-delta ${fpsDelta >= 0 ? 'fg-delta-good' : 'fg-delta-bad'}`}>
                {fpsDelta >= 0 ? `+${fpsDelta.toFixed(1)}` : fpsDelta.toFixed(1)}
              </span>
            )}
          </div>
          <div className="fg-metric-sub">Confluence SLA &ge; {sla?.minAvgFps ?? 60} FPS</div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">1% Low Stability</div>
          <div
            className="fg-metric-value mono"
            style={{
              color:
                run.onePercentLowFps < (sla?.minOnePercentLowFps ?? 45)
                  ? 'var(--fail-fg)'
                  : undefined,
            }}
          >
            {run.onePercentLowFps.toFixed(1)} FPS
          </div>
          <div className="fg-metric-sub">SLA &ge; {sla?.minOnePercentLowFps ?? 45} FPS</div>
        </div>

        <div className="fg-metric-cell">
          <div className="fg-metric-label">Peak GPU Memory</div>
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
        {/* Nsight / Chromatic Precision Toolbar */}
        <div className="fg-inspector-toolbar">
          <div className="fg-cluster">
            <div className="fg-seg" role="tablist" aria-label="Render comparison mode">
              {(
                [
                  { id: 'wipe', label: 'Split Wipe' },
                  { id: 'heatmap', label: 'Delta Heatmap' },
                  { id: 'onion', label: 'Onion Skin' },
                  { id: 'side', label: 'Side-by-Side' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`fg-seg-btn ${mode === tab.id ? 'fg-seg-btn-active' : ''}`}
                  onClick={() => setMode(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {mode === 'onion' && (
              <div className="fg-cluster" style={{ marginLeft: 4 }}>
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Blend {onionAlpha}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={onionAlpha}
                  onChange={(e) => setOnionAlpha(Number(e.target.value))}
                  style={{ width: 88 }}
                />
              </div>
            )}
          </div>

          <div className="fg-cluster">
            {mode !== 'side' && (
              <>
                <button
                  type="button"
                  className={`fg-chip ${loupeEnabled ? 'fg-chip-active' : ''}`}
                  onClick={() => setLoupeEnabled((v) => !v)}
                >
                  2.4x Loupe {loupeEnabled ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  className={`fg-chip ${pinMode ? 'fg-chip-active' : ''}`}
                  onClick={() => setPinMode((v) => !v)}
                >
                  {pinMode ? 'Click pixel to pin...' : 'Pin Defect (x,y)'}
                </button>
              </>
            )}
            {pins.length > 0 && (
              <button
                type="button"
                className="fg-btn fg-btn-ghost"
                style={{ fontSize: 11, padding: '2px 6px' }}
                onClick={() => setPins([])}
              >
                Clear pins ({pins.length})
              </button>
            )}
          </div>
        </div>

        {/* Viewport Render Area */}
        {noRenders ? (
          <div className="fg-split-stage" style={{ display: 'grid', placeItems: 'center' }}>
            <div className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', padding: 24 }}>
              {evidenceState === 'loading'
                ? 'Loading renders captured on the GPU VM...'
                : run.status === 'RUNNING'
                  ? 'Waiting for the GPU VM to deliver renders...'
                  : run.error
                    ? `No renders: ${run.error}`
                    : 'This run delivered no screenshots.'}
            </div>
          </div>
        ) : mode === 'side' ? (
          <div className="fg-side-by-side">
            <div className="fg-side-pane">
              <img src={leftRenderSrc} alt={leftLabel} className="fg-split-img" />
              <div className="fg-hud-tag mono" style={{ left: 8 }}>
                {leftLabel}
              </div>
            </div>
            <div className="fg-side-pane">
              <img src={rightRenderSrc} alt={rightLabel} className="fg-split-img" />
              <div className="fg-hud-tag mono" style={{ left: 8 }}>
                {rightLabel}
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={stageRef}
            className={`fg-split-stage ${
              pinMode
                ? 'fg-split-stage-pinmode'
                : mode === 'wipe'
                  ? 'fg-split-stage-draggable'
                  : ''
            }`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => {
              setDragging(false);
              setHoverPos(null);
            }}
          >
            {mode === 'heatmap' && realDiff ? (
              <>
                <img src={realDiff} alt="Pixel diff heatmap" className="fg-split-img" />
                <div className="fg-hud-tag mono" style={{ left: 10 }}>
                  PIXEL DIFF · {run.buildId} vs {baselineRef} (computed on the GPU VM)
                </div>
                <div className="fg-hud-tag mono" style={{ right: 10 }}>
                  {run.renderDiff
                    ? `Changed: ${run.renderDiff.changedPixelPct}% px · Max dRGB: ${run.renderDiff.maxDelta ?? 'n/a'} · SSIM ${run.renderDiff.ssim}`
                    : ''}
                </div>
              </>
            ) : mode === 'heatmap' ? (
              <>
                <canvas ref={heatmapCanvasRef} className="fg-split-img" />
                <div className="fg-hud-tag mono" style={{ left: 10 }}>
                  {isSimulated ? 'SIMULATED · ' : ''}PIXEL DELTA HEATMAP
                </div>
                <div className="fg-hud-tag mono" style={{ right: 10 }}>
                  {heatmapStats
                    ? `Changed: ${heatmapStats.hotPct}% px · Max dRGB: ${heatmapStats.maxDelta}`
                    : 'Computing pixel delta...'}
                </div>
              </>
            ) : mode === 'onion' ? (
              <>
                <img src={leftRenderSrc} alt={leftLabel} className="fg-split-img" />
                <img
                  src={rightRenderSrc}
                  alt={rightLabel}
                  className="fg-split-img"
                  style={{ opacity: onionAlpha / 100 }}
                />
                <div className="fg-hud-tag mono" style={{ left: 10 }}>
                  ONION SKIN · {onionAlpha}% CANDIDATE OVERLAY
                </div>
              </>
            ) : (
              <>
                <img src={rightRenderSrc} alt={rightLabel} className="fg-split-img" />
                <img
                  src={leftRenderSrc}
                  alt={leftLabel}
                  className="fg-split-img"
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                />
                <div className="fg-split-divider" style={{ left: `${splitPct}%` }}>
                  <div className="fg-split-handle mono">&harr; {Math.round(splitPct)}%</div>
                </div>
                <div className="fg-hud-tag mono" style={{ left: 10 }}>
                  {leftLabel}
                </div>
                <div className="fg-hud-tag mono" style={{ right: 10 }}>
                  {rightLabel}
                </div>
              </>
            )}

            {/* Dropped Precision Defect Pins */}
            {pins.map((p) => (
              <div
                key={p.id}
                className="fg-pin-marker mono"
                style={{ left: `${p.xPct}%`, top: `${p.yPct}%` }}
                title={`#${p.id} (${p.pxX}, ${p.pxY})`}
              >
                {p.id}
              </div>
            ))}

            {/* 2.4x Hover Magnifier Loupe */}
            {loupeEnabled && hoverPos && (
              <div
                className="fg-loupe"
                style={{
                  left: `calc(${hoverPos.xPct}% + ${hoverPos.xPct > 72 ? -146 : 16}px)`,
                  top: `calc(${hoverPos.yPct}% + ${hoverPos.yPct > 62 ? -146 : 16}px)`,
                  backgroundImage: `url(${
                    mode === 'wipe' && hoverPos.xPct < splitPct ? leftRenderSrc : rightRenderSrc
                  })`,
                  backgroundSize: '240% 240%',
                  backgroundPosition: `${hoverPos.xPct}% ${hoverPos.yPct}%`,
                }}
              >
                <div className="fg-loupe-coords mono">
                  x:{hoverPxX} y:{hoverPxY}
                </div>
              </div>
            )}

            {hoverPos && !loupeEnabled && (
              <div className="fg-hud-tag fg-hud-bottom mono" style={{ right: 10 }}>
                {hoverPxX}&times;{hoverPxY}px{' '}
                {mode === 'wipe' ? '· Drag anywhere to wipe' : ''}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
