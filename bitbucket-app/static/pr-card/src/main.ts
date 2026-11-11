import { invoke, view } from '@forge/bridge';

async function callResolver<T>(fn: string, payload?: Record<string, unknown>): Promise<T> {
  const res = await invoke<T>(fn, payload);
  if (res && typeof res === 'object' && 'body' in res && 'metadata' in res) {
    return (res as { body: T }).body;
  }
  return res as T;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function renderSettings(root: HTMLElement) {
  const state = await callResolver<{ bridgeUrl: string; hasSecret: boolean }>('getBridgeSettings');
  root.innerHTML = `
    <div class="card">
      <div class="topbar">
        <strong>FrameGate · Bitbucket &harr; Jira Spot GPU Bridge</strong>
        <span class="badge neutral mono">${state.hasSecret ? 'HMAC CONFIGURED' : 'SANDBOX MODE'}</span>
      </div>
      <div class="body">
        <div style="color:var(--text-secondary);">
          Paste the Webtrigger URL and HMAC secret from Jira Admin &rarr; FrameGate Compute &amp; FinOps (or leave blank for Evaluation Sandbox).
        </div>
        <div>
          <label class="kpi-label">FRAMEGATE_JIRA_WEBTRIGGER_URL</label>
          <input id="fg-url" class="mono" placeholder="https://.../gpu-telemetry-callback" value="${escapeHtml(state.bridgeUrl)}" />
        </div>
        <div>
          <label class="kpi-label">FRAMEGATE_HMAC_SECRET</label>
          <input id="fg-sec" class="mono" type="password" placeholder="Shared HMAC secret from Jira Admin..." />
        </div>
        <div class="row">
          <button id="fg-save" class="primary">Save Bridge Settings</button>
          <span id="fg-msg" style="font-size:12px;color:var(--pass-fg);"></span>
        </div>
      </div>
    </div>
  `;

  document.getElementById('fg-save')?.addEventListener('click', async () => {
    const bridgeUrl = (document.getElementById('fg-url') as HTMLInputElement).value;
    const bridgeSecret = (document.getElementById('fg-sec') as HTMLInputElement).value;
    await callResolver('saveBridgeSettings', { bridgeUrl, bridgeSecret });
    const msg = document.getElementById('fg-msg');
    if (msg) msg.textContent = 'Saved FrameGate bridge configuration.';
  });
}

async function renderPrCard(root: HTMLElement) {
  const data = await callResolver<{
    prCtx: { issueKey: string; buildId: string; sourceBranch: string };
    gpuStatus: {
      sla: { minAvgFps: number; maxVramGb: number; maxP99LatencyMs?: number };
      latestRun: {
        buildId: string;
        status: string;
        avgFps: number;
        peakVramGb: number;
        estimatedCostUsd?: number;
        intent?: string;
        summary: string;
        artifacts?: Array<{ kind: string; title: string }>;
        computeResults?: Record<string, string | number>;
      } | null;
    };
    mergeVerdict: { success: boolean; message: string };
    isBridgeConfigured: boolean;
  }>('getPrGpuCard', {});

  const run = data.gpuStatus.latestRun;
  const badgeClass = data.mergeVerdict.success ? 'ship' : 'block';
  const badgeLabel = data.mergeVerdict.success ? 'MERGE ALLOWED · SHIP' : 'MERGE BLOCKED';
  const artifacts = (run?.artifacts || []).map((a) => a.kind).join(', ') || 'none';
  const isCompute = Boolean(run?.computeResults?.p99LatencyMs !== undefined);

  const primaryLabel = isCompute
    ? `p99 Latency (<= ${data.gpuStatus.sla.maxP99LatencyMs ?? 45} ms)`
    : `Avg Rate (>= ${data.gpuStatus.sla.minAvgFps} FPS)`;
  const primaryVal = isCompute
    ? `${run?.computeResults?.p99LatencyMs} ms`
    : `${(run?.avgFps ?? 0).toFixed(1)} FPS`;
  const costVal = `$${(run?.estimatedCostUsd ?? 0.011).toFixed(3)} · Reclaimed`;

  root.innerHTML = `
    <div class="card">
      <div class="topbar">
        <div>
          <strong>FrameGate Spot GPU</strong>
          <span class="mono" style="color:var(--text-muted);margin-left:6px;">${escapeHtml(data.prCtx.issueKey)}</span>
          <span class="badge neutral mono" style="margin-left:6px;">${escapeHtml(data.isBridgeConfigured ? 'JIRA BRIDGE' : 'SANDBOX')}</span>
        </div>
        <span class="badge ${badgeClass} mono">${badgeLabel}</span>
      </div>
      <div class="body">
        ${
          run
            ? `
          <div class="strip">
            <div class="cell">
              <div class="kpi-label">${escapeHtml(primaryLabel)}</div>
              <div class="kpi-val mono">${escapeHtml(primaryVal)}</div>
            </div>
            <div class="cell">
              <div class="kpi-label">Peak VRAM (&le; ${data.gpuStatus.sla.maxVramGb} GB)</div>
              <div class="kpi-val mono">${run.peakVramGb.toFixed(1)} GB</div>
            </div>
            <div class="cell">
              <div class="kpi-label">Spot Cost &amp; TTL</div>
              <div class="kpi-val mono" style="font-size:11.5px;">${escapeHtml(costVal)}</div>
            </div>
            <div class="cell">
              <div class="kpi-label">Evidence</div>
              <div class="kpi-val mono" style="font-size:11px;">${escapeHtml(artifacts)}</div>
            </div>
          </div>
          <div style="color:var(--text-secondary);font-size:12px;">${escapeHtml(data.mergeVerdict.message)}</div>
        `
            : `<div style="color:var(--text-muted);">No Cloud GPU verification has run for ${escapeHtml(data.prCtx.issueKey)} yet.</div>`
        }
        <div>
          <label class="kpi-label">PR Verification Intent (EN / PL · Ctrl+Enter to run):</label>
          <textarea id="pr-intent" rows="2">${escapeHtml(
            run?.intent ||
              `Compare PR branch ${data.prCtx.sourceBranch} against main on Spot L4 GPU and enforce Confluence SLA`
          )}</textarea>
        </div>
        <div class="row">
          <select id="pr-build" class="mono" style="width:205px;">
            <option value="fix/water-ssr">fix/water-ssr (Candidate · PASS)</option>
            <option value="build-141">build-141 (NaN Shader · BLOCK)</option>
            <option value="feat/awq-kernel">feat/awq-kernel (CUDA / vLLM)</option>
          </select>
          <button id="pr-run" class="primary">Run on Spot GPU (~$0.011)</button>
        </div>
      </div>
    </div>
  `;

  const sel = document.getElementById('pr-build') as HTMLSelectElement | null;
  if (sel && run?.buildId === 'build-141') sel.value = 'build-141';
  if (sel && run?.buildId === 'feat/awq-kernel') sel.value = 'feat/awq-kernel';

  const triggerRun = async () => {
    const btn = document.getElementById('pr-run') as HTMLButtonElement;
    const intent = (document.getElementById('pr-intent') as HTMLTextAreaElement).value;
    const buildIdOverride = (document.getElementById('pr-build') as HTMLSelectElement).value;
    btn.disabled = true;
    const stages = [
      '1/4 Resolving SLA & .framegate.yml...',
      '2/4 Booting Spot L4 (TTL 600s)...',
      '3/4 Executing GPU container...',
      '4/4 Syncing PR Merge Gate...',
    ];
    let idx = 0;
    btn.textContent = stages[0];
    const timer = window.setInterval(() => {
      idx = Math.min(stages.length - 1, idx + 1);
      btn.textContent = stages[idx];
    }, 450);
    try {
      await callResolver('triggerPrIntentRun', { intent, buildIdOverride });
      await new Promise((r) => window.setTimeout(r, 1100));
    } finally {
      window.clearInterval(timer);
    }
    await renderPrCard(root);
  };

  document.getElementById('pr-run')?.addEventListener('click', triggerRun);
  document.getElementById('pr-intent')?.addEventListener('keydown', (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      triggerRun();
    }
  });
}

(async () => {
  try {
    view.theme.enable();
  } catch {
    // ignore outside Bitbucket host frame
  }
  const root = document.getElementById('app');
  if (!root) return;
  try {
    const ctx = await view.getContext();
    if (ctx?.moduleKey === 'framegate-bb-settings') {
      await renderSettings(root);
    } else {
      await renderPrCard(root);
    }
  } catch (err) {
    root.textContent = `Failed to initialize Bitbucket PR Gate: ${(err as Error).message}`;
  }
})();
