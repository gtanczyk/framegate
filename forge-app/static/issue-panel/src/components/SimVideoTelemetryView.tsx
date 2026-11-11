import React, { useEffect, useRef, useState } from 'react';
import { GpuBenchmarkRun, PerformanceSla, VideoTimelineEvent } from '../uiTypes';

interface SimVideoTelemetryViewProps {
  run: GpuBenchmarkRun;
  sla: PerformanceSla | null;
  onSelectEventForDefect: (coords: string, summary: string) => void;
}

const DURATION_SEC = 8.0;

// Deterministic 41-sample frame-time curve (0.0s .. 8.0s at 0.2s step)
function buildFrameTimeSamples(isBlocked: boolean): Array<{ t: number; ms: number }> {
  const out: Array<{ t: number; ms: number }> = [];
  for (let i = 0; i <= 40; i += 1) {
    const t = Number((i * 0.2).toFixed(1));
    let ms = 14.1 + Math.sin(i * 0.55) * 1.1;
    if (Math.abs(t - 4.2) <= 0.45) {
      ms = isBlocked ? 38.4 - Math.abs(t - 4.2) * 22 : 29.8 - Math.abs(t - 4.2) * 18;
    } else if (isBlocked && Math.abs(t - 6.1) <= 0.4) {
      ms = 41.2 - Math.abs(t - 6.1) * 24;
    }
    out.push({ t, ms: Number(ms.toFixed(1)) });
  }
  return out;
}

export function SimVideoTelemetryView({
  run,
  sla,
  onSelectEventForDefect,
}: SimVideoTelemetryViewProps) {
  const [timeSec, setTimeSec] = useState(4.2);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 0.5>(1);
  const [scrubbing, setScrubbing] = useState(false);

  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const isBlocked = run.status === 'BLOCK';
  const samples = buildFrameTimeSamples(isBlocked);
  const slaFps = sla?.minAvgFps ?? 60;
  const slaBudgetMs = Number((1000 / slaFps).toFixed(1)); // e.g., 16.7 ms for 60 FPS

  const events: VideoTimelineEvent[] = run.videoEvents || [
    { timeSec: 1.4, label: 'Warmup OK', frameTimeMs: 13.8, severity: 'nominal' },
    { timeSec: 4.2, label: 'LiDAR raycast spike', frameTimeMs: 29.8, severity: 'spike' },
    { timeSec: 6.8, label: 'Obstacle clearance 0.42 m', frameTimeMs: 15.6, severity: 'nominal' },
  ];

  // Playback loop
  useEffect(() => {
    if (!playing) return;
    const stepSec = speed === 1 ? 0.16 : 0.08;
    const timer = window.setInterval(() => {
      setTimeSec((prev) => {
        const next = Number((prev + stepSec).toFixed(2));
        return next > DURATION_SEC ? 0 : next;
      });
    }, 160);
    return () => window.clearInterval(timer);
  }, [playing, speed]);

  // Interpolated instantaneous frame time & obstacle clearance
  const nearestIdx = Math.min(samples.length - 1, Math.max(0, Math.round(timeSec / 0.2)));
  const instantMs = samples[nearestIdx]?.ms ?? 15.2;
  const instantFps = Number((1000 / instantMs).toFixed(1));
  const isSpike = instantMs > slaBudgetMs + 4;
  const clearanceM = Math.abs(timeSec - 4.2) < 0.5 ? 0.19 : 0.42 + Math.cos(timeSec) * 0.08;

  // Draw procedural LiDAR raycast cone & dynamic bounding box HUD onto canvas
  useEffect(() => {
    const canvas = hudCanvasRef.current;
    if (!canvas) return;
    const w = 640;
    const h = 360;
    canvas.width = w * 2;
    canvas.height = h * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 1. LiDAR sweeping sector fan at bottom-center (robot ego frame)
    const originX = w * 0.5;
    const originY = h * 0.94;
    const radius = 155;
    const sweepCenter = -Math.PI / 2 + Math.sin(timeSec * 2.1) * 0.42;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(originX, originY);
    ctx.arc(originX, originY, radius, -Math.PI * 0.82, -Math.PI * 0.18);
    ctx.closePath();
    ctx.fillStyle = isSpike ? 'rgba(248, 113, 104, 0.12)' : 'rgba(75, 206, 151, 0.10)';
    ctx.fill();
    ctx.strokeStyle = isSpike ? 'rgba(248, 113, 104, 0.5)' : 'rgba(87, 157, 255, 0.42)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Active LiDAR scan beam
    ctx.beginPath();
    ctx.moveTo(originX, originY);
    ctx.lineTo(originX + Math.cos(sweepCenter) * radius, originY + Math.sin(sweepCenter) * radius);
    ctx.strokeStyle = isSpike ? '#f87168' : '#4bce97';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Dynamic obstacle bounding box in warehouse aisle
    const boxX = Math.round(w * 0.54 + (timeSec - 4.0) * -9);
    const boxY = Math.round(h * 0.42);
    const boxW = 104;
    const boxH = 88;
    ctx.strokeStyle = isSpike ? '#f87168' : '#579dff';
    ctx.lineWidth = 1.6;
    ctx.setLineDash(isSpike ? [] : [5, 3]);
    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.setLineDash([]);

    // Label pill above obstacle box
    ctx.fillStyle = 'rgba(11, 15, 23, 0.82)';
    ctx.fillRect(boxX, boxY - 20, 154, 18);
    ctx.fillStyle = isSpike ? '#f87168' : '#e2e8f0';
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      `AMR-OBS · ${clearanceM.toFixed(2)}m ${isSpike ? 'STALL' : 'OK'}`,
      boxX + 5,
      boxY - 7
    );
    ctx.restore();
  }, [timeSec, isSpike, clearanceM]);

  const scrubFromClientX = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setTimeSec(Number((ratio * DURATION_SEC).toFixed(2)));
  };

  // Build SVG polyline path across 600x68 coordinate box
  const W = 600;
  const H = 68;
  const maxMs = 46;
  const yForMs = (ms: number) => Math.max(6, Math.min(H - 8, H - (ms / maxMs) * (H - 14) - 4));
  const xForTime = (t: number) => (t / DURATION_SEC) * W;

  const polyPoints = samples.map((s) => `${xForTime(s.t).toFixed(1)},${yForMs(s.ms).toFixed(1)}`).join(' ');
  const areaPoints = `0,${H} ${polyPoints} ${W},${H}`;
  const slaY = yForMs(slaBudgetMs);
  const playheadX = xForTime(timeSec);

  return (
    <>
      <div className="fg-metrics-strip">
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Sustained Sim Rate</div>
          <div
            className="fg-metric-value mono"
            style={{ color: run.avgFps < slaFps ? 'var(--fail-fg)' : 'var(--pass-fg)' }}
          >
            {run.avgFps.toFixed(1)} FPS
          </div>
          <div className="fg-metric-sub">SLA &ge; {slaFps} FPS</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Instant Frame Time</div>
          <div
            className="fg-metric-value mono"
            style={{ color: isSpike ? 'var(--fail-fg)' : undefined }}
          >
            {instantMs.toFixed(1)} ms
          </div>
          <div className="fg-metric-sub">{instantFps} FPS @ playhead</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Peak Raycast Spike</div>
          <div className="fg-metric-value mono" style={{ color: 'var(--warn-fg)' }}>
            {isBlocked ? '41.2 ms' : '29.8 ms'}
          </div>
          <div className="fg-metric-sub">@ 00:04.2 sector-b2</div>
        </div>
        <div className="fg-metric-cell">
          <div className="fg-metric-label">Peak GPU Memory</div>
          <div className="fg-metric-value mono">{run.peakVramGb.toFixed(1)} GB</div>
          <div className="fg-metric-sub">NVENC 1080p60 capture</div>
        </div>
      </div>

      <div className="fg-viewport-wrap">
        {/* Toolbar */}
        <div className="fg-inspector-toolbar">
          <div className="fg-cluster">
            <button
              type="button"
              className="fg-btn"
              style={{ padding: '4px 10px', fontSize: 11.5 }}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? 'Pause Capture' : 'Play 8.0s Capture'}
            </button>
            <div className="fg-seg" aria-label="Playback speed">
              <button
                type="button"
                className={`fg-seg-btn ${speed === 1 ? 'fg-seg-btn-active' : ''}`}
                onClick={() => setSpeed(1)}
              >
                1.0x
              </button>
              <button
                type="button"
                className={`fg-seg-btn ${speed === 0.5 ? 'fg-seg-btn-active' : ''}`}
                onClick={() => setSpeed(0.5)}
              >
                0.5x Slow
              </button>
            </div>
          </div>

          <button
            type="button"
            className="fg-chip"
            onClick={() =>
              onSelectEventForDefect(
                `00:0${timeSec.toFixed(1)} · sector-b2`,
                `Simulation frame-time ${instantMs.toFixed(1)} ms (${instantFps} FPS) at 00:0${timeSec.toFixed(1)}s on ${run.buildId}`
              )
            }
          >
            Pin 00:0{timeSec.toFixed(1)}s to Sub-task
          </button>
        </div>

        {/* Simulation Viewport + Procedural LiDAR Overlay */}
        <div className="fg-split-stage">
          <img
            src="./renders/sim-warehouse.jpg"
            alt="Headless AMR Warehouse LiDAR Simulation"
            className="fg-split-img"
            style={{
              transform: `scale(1.05) translateX(${((timeSec - 4) * -1.4).toFixed(2)}%)`,
              transition: playing ? 'transform 0.16s linear' : 'none',
            }}
          />
          <canvas ref={hudCanvasRef} className="fg-split-img" />
          <div className="fg-hud-tag mono" style={{ left: 10 }}>
            NVENC 1080p60 · 00:0{timeSec.toFixed(2)} / 00:08.00
          </div>
          <div
            className="fg-hud-tag mono"
            style={{
              right: 10,
              borderColor: isSpike ? 'rgba(248, 113, 104, 0.75)' : 'rgba(255, 255, 255, 0.16)',
              color: isSpike ? '#f87168' : '#e6edf3',
            }}
          >
            {instantMs.toFixed(1)} ms ({instantFps} FPS) {isSpike ? '· RAYCAST SPIKE' : '· NOMINAL'}
          </div>
        </div>

        {/* Synchronized Interactive SVG Frame-Time Telemetry Scrubber */}
        <div className="fg-scrubber-box">
          <div className="fg-row" style={{ fontSize: 11 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
              Frame-Time Telemetry Scrubber (drag to inspect spikes)
            </span>
            <span className="mono" style={{ color: 'var(--text-muted)' }}>
              Dashed line: {slaBudgetMs} ms ({slaFps} FPS Confluence SLA)
            </span>
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="fg-scrubber-svg"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setPlaying(false);
              setScrubbing(true);
              scrubFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (scrubbing) scrubFromClientX(e.clientX);
            }}
            onPointerUp={() => setScrubbing(false)}
          >
            {/* Red anomaly highlight band around 4.2s */}
            <rect
              x={xForTime(3.75)}
              y={0}
              width={xForTime(4.65) - xForTime(3.75)}
              height={H}
              fill="rgba(201, 55, 44, 0.12)"
            />

            {/* Area & Curve */}
            <polygon points={areaPoints} fill="rgba(12, 102, 228, 0.12)" />
            <polyline
              points={polyPoints}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeLinejoin="round"
            />

            {/* Confluence SLA frame-time budget line */}
            <line
              x1={0}
              y1={slaY}
              x2={W}
              y2={slaY}
              stroke="var(--warn-fg)"
              strokeWidth="1.2"
              strokeDasharray="4 3"
            />

            {/* Event pins */}
            {events.map((ev) => (
              <circle
                key={`${ev.timeSec}-${ev.label}`}
                cx={xForTime(ev.timeSec)}
                cy={yForMs(ev.frameTimeMs)}
                r={4}
                fill={ev.severity === 'spike' ? 'var(--fail-fg)' : 'var(--pass-fg)'}
                stroke="#ffffff"
                strokeWidth="1.2"
              />
            ))}

            {/* Playhead cursor */}
            <line
              x1={playheadX}
              y1={0}
              x2={playheadX}
              y2={H}
              stroke="var(--text-primary)"
              strokeWidth="1.8"
            />
          </svg>

          <div className="fg-cluster">
            {events.map((ev) => (
              <button
                key={`${ev.timeSec}-${ev.label}`}
                type="button"
                className={`fg-chip mono ${
                  Math.abs(timeSec - ev.timeSec) < 0.22 ? 'fg-chip-active' : ''
                }`}
                onClick={() => {
                  setPlaying(false);
                  setTimeSec(ev.timeSec);
                }}
              >
                00:0{ev.timeSec.toFixed(1)} · {ev.label} ({ev.frameTimeMs}ms)
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
