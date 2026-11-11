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
      <div>
        <strong>FrameGate — Konfiguracja Mostu Bitbucket ↔ Jira Cloud GPU</strong>
        <div style="font-size:12px;color:#64748b;margin-top:4px;">
          Wklej adres Forge Webtrigger URL oraz sekret HMAC z ustawień FrameGate w Jirze (lub pozostaw puste dla trybu Demo Sandbox).
        </div>
      </div>
      <div>
        <label class="kpi-label">Jira FrameGate Webtrigger URL</label>
        <input id="fg-url" placeholder="https://.../gpu-telemetry-callback" value="${escapeHtml(state.bridgeUrl)}" />
      </div>
      <div>
        <label class="kpi-label">Współdzielony sekret HMAC (status: ${state.hasSecret ? 'SKONFIGUROWANY' : 'TRYB SANDBOX'})</label>
        <input id="fg-sec" type="password" placeholder="Wklej sekret HMAC z panelu Admina Jiry..." />
      </div>
      <div class="row">
        <button id="fg-save" class="primary">Zapisz połączenie</button>
        <span id="fg-msg" style="font-size:12px;color:#166534;"></span>
      </div>
    </div>
  `;

  document.getElementById('fg-save')?.addEventListener('click', async () => {
    const bridgeUrl = (document.getElementById('fg-url') as HTMLInputElement).value;
    const bridgeSecret = (document.getElementById('fg-sec') as HTMLInputElement).value;
    await callResolver('saveBridgeSettings', { bridgeUrl, bridgeSecret });
    const msg = document.getElementById('fg-msg');
    if (msg) msg.textContent = 'Zapisano ustawienia mostu FrameGate!';
  });
}

async function renderPrCard(root: HTMLElement) {
  const data = await callResolver<{
    prCtx: { issueKey: string; buildId: string; sourceBranch: string };
    gpuStatus: {
      sla: { minAvgFps: number; maxVramGb: number };
      latestRun: {
        buildId: string;
        status: string;
        avgFps: number;
        peakVramGb: number;
        intent?: string;
        summary: string;
        artifacts?: Array<{ kind: string; title: string }>;
      } | null;
    };
    mergeVerdict: { success: boolean; message: string };
    isBridgeConfigured: boolean;
  }>('getPrGpuCard', {});

  const run = data.gpuStatus.latestRun;
  const badgeClass = data.mergeVerdict.success ? 'ship' : 'block';
  const badgeLabel = data.mergeVerdict.success ? 'MERGE ALLOWED (SHIP)' : 'MERGE BLOCKED';
  const artifacts = (run?.artifacts || []).map((a) => a.kind).join(', ') || 'brak';

  root.innerHTML = `
    <div class="card">
      <div class="row">
        <div>
          <strong>🤖 FrameGate GPU • ${escapeHtml(data.prCtx.issueKey)}</strong>
          <span class="badge neutral">${escapeHtml(data.isBridgeConfigured ? 'JIRA BRIDGE LIVE' : 'SANDBOX')}</span>
        </div>
        <span class="badge ${badgeClass}">${badgeLabel}</span>
      </div>
      ${
        run
          ? `
        <div class="grid">
          <div class="kpi">
            <div class="kpi-label">Średnie FPS (SLA >= ${data.gpuStatus.sla.minAvgFps})</div>
            <div class="kpi-val">${run.avgFps.toFixed(1)} FPS</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">VRAM (max ${data.gpuStatus.sla.maxVramGb} GB)</div>
            <div class="kpi-val">${run.peakVramGb.toFixed(1)} GB</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Artefakty Agenta</div>
            <div class="kpi-val" style="font-size:11px;">${escapeHtml(artifacts)}</div>
          </div>
        </div>
        <div style="font-size:12px;color:#334155;">${escapeHtml(data.mergeVerdict.message)}</div>
      `
          : `<div style="font-size:12px;">Brak przebiegu GPU dla tego PR.</div>`
      }
      <div>
        <label class="kpi-label">Zleć intencję NL dla tej gałęzi PR:</label>
        <textarea id="pr-intent" rows="2">${escapeHtml(
          run?.intent ||
            `Sprawdź gałąź ${data.prCtx.sourceBranch} na GPU: zrób screenshoty Before/After, nagraj 6s wideo i wystaw Merge Check`
        )}</textarea>
      </div>
      <div class="row">
        <select id="pr-build" style="width:155px;">
          <option value="build-142">build-142 (Fix • PASS)</option>
          <option value="build-141">build-141 (Glitch • BLOCK)</option>
        </select>
        <button id="pr-run" class="primary">⚡ Wykonaj na GPU</button>
      </div>
    </div>
  `;

  const sel = document.getElementById('pr-build') as HTMLSelectElement | null;
  if (sel && run?.buildId === 'build-141') sel.value = 'build-141';

  document.getElementById('pr-run')?.addEventListener('click', async () => {
    const btn = document.getElementById('pr-run') as HTMLButtonElement;
    const intent = (document.getElementById('pr-intent') as HTMLTextAreaElement).value;
    const buildIdOverride = (document.getElementById('pr-build') as HTMLSelectElement).value;
    btn.disabled = true;
    btn.textContent = 'Uruchamianie Agenta...';
    await callResolver('triggerPrIntentRun', { intent, buildIdOverride });
    await renderPrCard(root);
  });
}

(async () => {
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
    root.textContent = `Błąd inicjalizacji widoku Bitbucket: ${(err as Error).message}`;
  }
})();
