import React, { useEffect, useState } from 'react';
import { GpuBenchmarkRun } from '../uiTypes';

interface RunProgressProps {
  run: GpuBenchmarkRun;
  gpuLabel: string;
  zone: string;
  ttlMinutes: number;
}

const STAGES: Array<{ phase: NonNullable<GpuBenchmarkRun['phase']>; title: string; detail: string }> = [
  { phase: 'planning', title: 'Planning', detail: 'Claude managed agent reads the intent and the repository' },
  { phase: 'provisioning', title: 'Provisioning', detail: 'Ephemeral Spot GPU VM with auto-delete TTL' },
  { phase: 'executing', title: 'Executing', detail: 'Benchmark, renders and diff on the GPU' },
];

/**
 * Status of an in-flight run. Shows the phase the backend reports and real elapsed time;
 * measurements appear only when the runner delivers them.
 */
export function RunProgress({ run, gpuLabel, zone, ttlMinutes }: RunProgressProps) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const elapsedSec = Math.max(0, Math.round((now - new Date(run.createdAt).getTime()) / 1000));
  const activeIdx = Math.max(
    0,
    STAGES.findIndex((s) => s.phase === (run.phase || (run.vmInstanceName ? 'executing' : 'planning')))
  );

  return (
    <div className="fg-theater" role="status" aria-live="polite">
      <div className="fg-row">
        <div className="fg-cluster">
          <span className="fg-pulse-dot" />
          <strong style={{ fontSize: 12.5 }}>
            {run.mode === 'gcp' ? `Run in progress on Spot ${gpuLabel}` : 'Planning (Evaluation Sandbox)'}
          </strong>
          {run.mode === 'gcp' && (
            <span className="fg-pill mono">
              {zone} · TTL {ttlMinutes * 60}s
            </span>
          )}
        </div>
        <span className="fg-pill mono">Elapsed: {elapsedSec}s</span>
      </div>

      <div className="fg-stage-grid">
        {STAGES.map((st, idx) => {
          const stateClass = idx < activeIdx ? 'fg-stage-done' : idx === activeIdx ? 'fg-stage-active' : '';
          return (
            <div key={st.title} className={`fg-stage-card ${stateClass}`}>
              <div className="fg-stage-num mono">
                <span>0{idx + 1}</span>
                <span>{idx < activeIdx ? 'DONE' : idx === activeIdx ? 'NOW' : 'WAIT'}</span>
              </div>
              <div className="fg-stage-title">{st.title}</div>
              <div className="fg-stage-sub">{st.detail}</div>
            </div>
          );
        })}
      </div>

      <pre className="fg-console mono">
        {[
          run.summary,
          run.plan?.plannerSessionId ? `planner session: ${run.plan.plannerSessionId}` : '',
          run.vmInstanceName ? `instance: ${run.vmInstanceName}` : '',
          run.serialTail
            ? `--- VM serial console (last lines) ---\n${run.serialTail.trim().split('\n').slice(-25).join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')}
      </pre>
    </div>
  );
}
