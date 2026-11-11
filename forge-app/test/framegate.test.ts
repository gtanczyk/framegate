import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSlaFromContent, DEFAULT_SLA } from '../src/confluence/slaParser';
import { createSandboxBenchmarkRun, evaluateRunAgainstSla } from '../src/sandbox/demoRuns';
import {
  buildSpotGpuInstancePayload,
  signCallbackPayload,
  verifyCallbackSignature,
} from '../src/gcp/computeClient';
import { DEFAULT_GPU_CONFIG } from '../src/storage/store';

describe('FrameGate Confluence SLA Parser', () => {
  it('extracts custom FPS, 1% low, VRAM and resolution from Confluence HTML table', () => {
    const html = `
      <table>
        <tr><th>Metric</th><th>Target</th></tr>
        <tr><td>Resolution</td><td>2560x1440</td></tr>
        <tr><td>Min Average FPS</td><td>>= 72 FPS</td></tr>
        <tr><td>1% Low FPS</td><td>55 FPS</td></tr>
        <tr><td>Memory Budget (VRAM)</td><td>8.5 GB</td></tr>
      </table>
    `;
    const sla = parseSlaFromContent(html, 'Swamp Level SLA', 'https://tanczyk-26.atlassian.net/wiki/pages/123');
    assert.equal(sla.sourceTitle, 'Swamp Level SLA');
    assert.equal(sla.resolution, '2560x1440');
    assert.equal(sla.minAvgFps, 72);
    assert.equal(sla.minOnePercentLowFps, 55);
    assert.equal(sla.maxVramGb, 8.5);
  });

  it('falls back to sensible 1080p 60 FPS defaults when page has no numbers', () => {
    const sla = parseSlaFromContent('<p>General notes without thresholds</p>');
    assert.equal(sla.minAvgFps, DEFAULT_SLA.minAvgFps);
    assert.equal(sla.minOnePercentLowFps, DEFAULT_SLA.minOnePercentLowFps);
    assert.equal(sla.maxVramGb, DEFAULT_SLA.maxVramGb);
  });
});

describe('FrameGate Verdict Evaluator & Sandbox Simulator', () => {
  it('blocks build-141 due to shader errors, low FPS, and VRAM overrun', () => {
    const run = createSandboxBenchmarkRun({
      issueKey: 'GAME-142',
      buildId: 'build-141',
      sceneName: 'Mroczne Bagna',
      sla: DEFAULT_SLA,
    });
    assert.equal(run.status, 'BLOCK');
    assert.ok(run.avgFps < DEFAULT_SLA.minAvgFps);
    assert.ok(run.shaderErrors > 0);
  });

  it('approves build-142 when all Confluence SLA targets pass', () => {
    const run = createSandboxBenchmarkRun({
      issueKey: 'GAME-142',
      buildId: 'build-142',
      sceneName: 'Mroczne Bagna',
      sla: DEFAULT_SLA,
    });
    assert.equal(run.status, 'SHIP');
    assert.ok(run.avgFps >= DEFAULT_SLA.minAvgFps);
    assert.equal(run.shaderErrors, 0);
  });

  it('detects single-metric 1% low violation even if average FPS passes', () => {
    const res = evaluateRunAgainstSla(
      { avgFps: 65, onePercentLowFps: 31, peakVramGb: 4.2, shaderErrors: 0 },
      DEFAULT_SLA,
      'build-150',
      'Forest'
    );
    assert.equal(res.status, 'BLOCK');
    assert.match(res.summary, /1% low/);
  });
});

describe('FrameGate GCP Spot GPU & HMAC Security', () => {
  it('signs and verifies callback payloads in constant time', () => {
    const body = JSON.stringify({ runId: 'run-1', issueKey: 'GAME-142', avgFps: 78.4 });
    const secret = 'super-secret-hmac-key-for-testing-123456';
    const sig = signCallbackPayload(body, secret);
    assert.equal(verifyCallbackSignature(body, sig, secret), true);
    assert.equal(verifyCallbackSignature(body + 'x', sig, secret), false);
    assert.equal(verifyCallbackSignature(body, 'deadbeef', secret), false);
  });

  it('builds a Spot VM Compute Engine payload with auto-delete and TTL shutdown timer', () => {
    const payload = buildSpotGpuInstancePayload({
      config: { ...DEFAULT_GPU_CONFIG, gcpProjectId: 'demo-gcp-proj', defaultTtlMinutes: 12 },
      instanceName: 'fg-game142-abc123',
      runId: 'run-abc123',
      issueKey: 'GAME-142',
      buildId: 'build-142',
      sceneName: 'Swamp',
      callbackUrl: 'https://example.atlassian.net/x1/callback',
      callbackSecret: 'sec123',
    });

    assert.equal(payload.name, 'fg-game142-abc123');
    const scheduling = payload.scheduling as { provisioningModel: string; instanceTerminationAction: string };
    assert.equal(scheduling.provisioningModel, 'SPOT');
    assert.equal(scheduling.instanceTerminationAction, 'DELETE');
    const items = (payload.metadata as { items: Array<{ key: string; value: string }> }).items;
    const script = items.find((i) => i.key === 'startup-script')?.value || '';
    assert.match(script, /shutdown -h now/);
    assert.match(script, /--gpus all/);
  });
});

import { synthesizeExecutionPlanLocally } from '../src/agent/intentPlanner';
import { evaluateWorkflowTransitionGate } from '../src/jira/workflowValidator';

describe('FrameGate Agentic NL Intent Planner & Jira Workflow Gate', () => {
  it('plans video flythrough + screenshots + Bitbucket PR delivery from Polish NL intent', () => {
    const plan = synthesizeExecutionPlanLocally({
      intent:
        'Odpal build-142, nagraj 6s wideo przelotu kamery, zrób screenshoty Before/After i wystaw check na PR w Bitbuckecie',
      issueKey: 'GAME-142',
      sceneName: 'Mroczne Bagna',
      sla: DEFAULT_SLA,
      config: DEFAULT_GPU_CONFIG,
      originSurface: 'jira',
    });

    assert.equal(plan.workloadKind, 'video-flythrough');
    assert.ok(plan.requestedArtifacts.includes('video'));
    assert.ok(plan.requestedArtifacts.includes('screenshots'));
    assert.ok(plan.deliveryTargets.includes('bitbucket-merge-check'));
    assert.ok(plan.deliveryTargets.includes('jira-workflow-gate'));
  });

  it('plans PyTorch CUDA numerical benchmark and computes latency/TFLOPS when requested in NL', () => {
    const plan = synthesizeExecutionPlanLocally({
      intent:
        'Uruchom nasz skrypt PyTorch CUDA na karcie L4 dla build-142 i policz p99 latency oraz TFLOPS',
      issueKey: 'GAME-142',
      sceneName: 'Model_Inference',
      sla: DEFAULT_SLA,
      config: DEFAULT_GPU_CONFIG,
      originSurface: 'rovo',
    });

    assert.equal(plan.workloadKind, 'cuda-compute');
    assert.ok(plan.requestedArtifacts.includes('compute-metrics'));
    const run = createSandboxBenchmarkRun({
      issueKey: 'GAME-142',
      buildId: 'build-142',
      sceneName: 'Model_Inference',
      sla: DEFAULT_SLA,
      intent: plan.intent,
      plan,
    });
    assert.equal(run.status, 'SHIP');
    assert.ok(run.computeResults?.throughput);
  });

  it('blocks Jira transition to Done on failed GPU run and allows on SHIP', () => {
    const emptyGate = evaluateWorkflowTransitionGate('GAME-142', [], DEFAULT_SLA);
    assert.equal(emptyGate.result, false);

    const blockedRun = createSandboxBenchmarkRun({
      issueKey: 'GAME-142',
      buildId: 'build-141',
      sceneName: 'Bagna',
      sla: DEFAULT_SLA,
    });
    const blockedGate = evaluateWorkflowTransitionGate('GAME-142', [blockedRun], DEFAULT_SLA);
    assert.equal(blockedGate.result, false);
    assert.match(blockedGate.errorMessage || '', /ZABLOKOWANY/);

    const shipRun = createSandboxBenchmarkRun({
      issueKey: 'GAME-142',
      buildId: 'build-142',
      sceneName: 'Bagna',
      sla: DEFAULT_SLA,
    });
    const shipGate = evaluateWorkflowTransitionGate('GAME-142', [shipRun, blockedRun], DEFAULT_SLA);
    assert.equal(shipGate.result, true);
  });
});
