import React, { useEffect, useState } from 'react';
import { LiveIntentPreview } from '../uiTypes';

interface LiveExecutionTheaterProps {
  issueKey: string;
  refName: string;
  gpuLabel: string;
  zone: string;
  ttlMinutes: number;
  livePreview: LiveIntentPreview;
  onSkipAnimation: () => void;
}

const STAGES = [
  { title: 'Context & SLA', detail: 'Confluence spec + .framegate.yml' },
  { title: 'Intent Synthesis', detail: 'Container & allowlisted flags' },
  { title: 'Spot GPU Boot', detail: 'Ephemeral VM + auto-DELETE TTL' },
  { title: 'GPU Execution', detail: 'Telemetry & artifact capture' },
  { title: 'Gate & Reclaim', detail: 'Jira + Bitbucket sync · VM deleted' },
];

export function LiveExecutionTheater({
  issueKey,
  refName,
  gpuLabel,
  zone,
  ttlMinutes,
  livePreview,
  onSkipAnimation,
}: LiveExecutionTheaterProps) {
  const [stepIdx, setStepIdx] = useState(0);
  const [tickMs, setTickMs] = useState(0);

  useEffect(() => {
    const stepTimer = window.setInterval(() => {
      setStepIdx((prev) => (prev < 4 ? prev + 1 : prev));
    }, 620);
    const clockTimer = window.setInterval(() => {
      setTickMs((prev) => prev + 120);
    }, 120);
    return () => {
      window.clearInterval(stepTimer);
      window.clearInterval(clockTimer);
    };
  }, []);

  const smPct = stepIdx < 2 ? 0 : stepIdx === 2 ? 34 : stepIdx === 3 ? 88 : 12;
  const vramGb = stepIdx < 2 ? 0.4 : stepIdx === 2 ? 2.1 : stepIdx === 3 ? 4.4 : 0.0;
  const tempC = stepIdx < 2 ? 36 : stepIdx === 2 ? 47 : stepIdx === 3 ? 59 : 41;
  const accruedUsd = Math.min(0.015, (tickMs / 3200) * 0.012);

  const allLogLines = [
    `[00.1s] Resolved Confluence SLA & repo allowlist (.framegate.yml -> profile: ${livePreview.profileLabel})`,
    `[00.6s] Compiled ${livePreview.detectedLang}->EN execution plan for ${issueKey} @ ref "${refName}"`,
    `[01.2s] Booted Spot ${gpuLabel} in ${zone} (scheduling.maxRunDuration=${ttlMinutes * 60}s, action=DELETE)`,
    `[01.9s] Executing workload (${livePreview.viewLabel}) · nvidia-smi SM=${smPct}% VRAM=${vramGb.toFixed(1)}GB`,
    `[02.6s] Uploading binary evidence to Jira + syncing Workflow & Bitbucket Merge Gates · Reclaiming Spot VM`,
  ];

  return (
    <div className="fg-theater" role="status" aria-live="polite">
      <div className="fg-row">
        <div className="fg-cluster">
          <span className="fg-pulse-dot" />
          <strong style={{ fontSize: 12.5 }}>
            Orchestrating Ephemeral Spot {gpuLabel} Verification
          </strong>
          <span className="fg-pill mono">
            {zone} · TTL {ttlMinutes * 60}s
          </span>
        </div>
        <div className="fg-cluster">
          <span className="fg-pill mono">Accrued: ${accruedUsd.toFixed(4)}</span>
          <button
            type="button"
            className="fg-btn fg-btn-ghost"
            style={{ fontSize: 11, padding: '2px 7px' }}
            onClick={onSkipAnimation}
          >
            Skip animation
          </button>
        </div>
      </div>

      <div className="fg-stage-grid">
        {STAGES.map((st, idx) => {
          const stateClass =
            idx < stepIdx ? 'fg-stage-done' : idx === stepIdx ? 'fg-stage-active' : '';
          return (
            <div key={st.title} className={`fg-stage-card ${stateClass}`}>
              <div className="fg-stage-num mono">
                <span>0{idx + 1}</span>
                <span>{idx < stepIdx ? 'DONE' : idx === stepIdx ? 'LIVE' : 'WAIT'}</span>
              </div>
              <div className="fg-stage-title">{st.title}</div>
              <div className="fg-stage-sub">{st.detail}</div>
            </div>
          );
        })}
      </div>

      <div className="fg-sat-grid">
        <div className="fg-sat-card">
          <span className="fg-metric-label">SM Core Occupancy</span>
          <strong className="mono" style={{ fontSize: 13 }}>
            {smPct}%
          </strong>
          <div className="fg-progress-track">
            <div
              className="fg-progress-fill"
              style={{ width: `${smPct}%`, background: 'var(--accent)' }}
            />
          </div>
        </div>
        <div className="fg-sat-card">
          <span className="fg-metric-label">Allocated VRAM</span>
          <strong className="mono" style={{ fontSize: 13 }}>
            {vramGb.toFixed(1)} / 24.0 GB
          </strong>
          <div className="fg-progress-track">
            <div
              className="fg-progress-fill"
              style={{ width: `${(vramGb / 24) * 100}%`, background: 'var(--pass-fg)' }}
            />
          </div>
        </div>
        <div className="fg-sat-card">
          <span className="fg-metric-label">GPU Core Temp</span>
          <strong className="mono" style={{ fontSize: 13 }}>
            {tempC} °C
          </strong>
          <div className="fg-progress-track">
            <div
              className="fg-progress-fill"
              style={{ width: `${tempC}%`, background: 'var(--accent)' }}
            />
          </div>
        </div>
        <div className="fg-sat-card">
          <span className="fg-metric-label">Hypervisor Watchdog</span>
          <strong className="mono" style={{ fontSize: 13, color: 'var(--pass-fg)' }}>
            ARMED ({ttlMinutes * 60}s)
          </strong>
          <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Zero-zombie guarantee</span>
        </div>
      </div>

      <pre className="fg-console mono">{allLogLines.slice(0, stepIdx + 1).join('\n')}</pre>
    </div>
  );
}
