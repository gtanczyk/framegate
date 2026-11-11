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
import { synthesizeExecutionPlanLocally } from '../src/agent/intentPlanner';
import { evaluateWorkflowTransitionGate } from '../src/jira/workflowValidator';
import { renderTelemetrySnapshotPng } from '../src/sandbox/pngGenerator';

describe('FrameGate Confluence SLA Parser', () => {
  it('extracts custom FPS, 1% low, VRAM, p99 latency and resolution from Confluence HTML table', () => {
    const html = `
      <table>
        <tr><th>Metric</th><th>Target</th></tr>
        <tr><td>Resolution</td><td>2560x1440</td></tr>
        <tr><td>Min Average FPS</td><td>>= 72 FPS</td></tr>
        <tr><td>1% Low FPS</td><td>55 FPS</td></tr>
        <tr><td>p99 Decode Latency</td><td><= 35 ms</td></tr>
        <tr><td>Memory Budget (VRAM)</td><td>8.5 GB</td></tr>
      </table>
    `;
    const sla = parseSlaFromContent(
      html,
      'Engineering GPU Quality Spec',
      'https://tanczyk-26.atlassian.net/wiki/pages/123'
    );
    assert.equal(sla.sourceTitle, 'Engineering GPU Quality Spec');
    assert.equal(sla.resolution, '2560x1440');
    assert.equal(sla.minAvgFps, 72);
    assert.equal(sla.minOnePercentLowFps, 55);
    assert.equal(sla.maxP99LatencyMs, 35);
    assert.equal(sla.maxVramGb, 8.5);
  });

  it('falls back to neutral English 1080p defaults when page has no numbers', () => {
    const sla = parseSlaFromContent('<p>General notes without thresholds</p>');
    assert.equal(sla.minAvgFps, DEFAULT_SLA.minAvgFps);
    assert.equal(sla.minOnePercentLowFps, DEFAULT_SLA.minOnePercentLowFps);
    assert.equal(sla.maxVramGb, DEFAULT_SLA.maxVramGb);
    assert.equal(sla.maxP99LatencyMs, 45);
  });
});

describe('FrameGate Polymorphic Verdict Evaluator & Binary Evidence Generator', () => {
  it('blocks regression candidate build-141 due to NaN shader error, low FPS, and VRAM overrun', () => {
    const run = createSandboxBenchmarkRun({
      issueKey: 'ENG-142',
      buildId: 'build-141',
      sceneName: 'harbor_dock_pbr',
      sla: DEFAULT_SLA,
    });
    assert.equal(run.status, 'BLOCK');
    assert.ok(run.avgFps < DEFAULT_SLA.minAvgFps);
    assert.ok(run.shaderErrors > 0);
    assert.equal(run.visualDiffPct, 34.8);
  });

  it('approves fix/water-ssr when all Confluence SLA targets pass and generates valid PNG bytes', () => {
    const run = createSandboxBenchmarkRun({
      issueKey: 'ENG-142',
      buildId: 'fix/water-ssr',
      sceneName: 'harbor_dock_pbr',
      sla: DEFAULT_SLA,
    });
    assert.equal(run.status, 'SHIP');
    assert.ok(run.avgFps >= DEFAULT_SLA.minAvgFps);
    assert.equal(run.shaderErrors, 0);

    const pngBuf = renderTelemetrySnapshotPng({
      isRegression: false,
      fpsSeries: run.fpsSeries,
      width: 320,
      height: 180,
    });
    // Verify PNG magic header: 89 50 4E 47 0D 0A 1A 0A
    assert.equal(pngBuf[0], 0x89);
    assert.equal(pngBuf[1], 0x50);
    assert.equal(pngBuf[2], 0x4e);
    assert.equal(pngBuf[3], 0x47);
  });

  it('detects single-metric 1% low violation even if average FPS passes', () => {
    const res = evaluateRunAgainstSla(
      { avgFps: 65, onePercentLowFps: 31, peakVramGb: 4.2, shaderErrors: 0 },
      DEFAULT_SLA,
      'candidate-150',
      'harbor_dock_pbr'
    );
    assert.equal(res.status, 'BLOCK');
    assert.match(res.summary, /1% low/);
  });
});

describe('FrameGate GCP Spot GPU Zero-Zombie TTL & HMAC Security', () => {
  it('signs and verifies callback payloads in constant time', () => {
    const body = JSON.stringify({ runId: 'run-1', issueKey: 'ENG-142', avgFps: 78.4 });
    const secret = 'super-secret-hmac-key-for-testing-123456';
    const sig = signCallbackPayload(body, secret);
    assert.equal(verifyCallbackSignature(body, sig, secret), true);
    assert.equal(verifyCallbackSignature(body + 'x', sig, secret), false);
    assert.equal(verifyCallbackSignature(body, 'deadbeef', secret), false);
  });

  it('builds a Spot VM Compute Engine payload with hypervisor maxRunDuration DELETE and TTL timer', () => {
    const payload = buildSpotGpuInstancePayload({
      config: { ...DEFAULT_GPU_CONFIG, gcpProjectId: 'demo-gcp-proj', defaultTtlMinutes: 12 },
      instanceName: 'fg-eng142-abc123',
      runId: 'run-abc123',
      issueKey: 'ENG-142',
      buildId: 'fix/water-ssr',
      sceneName: 'harbor_dock_pbr',
      callbackUrl: 'https://example.atlassian.net/x1/callback',
      callbackSecret: 'sec123',
    });

    assert.equal(payload.name, 'fg-eng142-abc123');
    const scheduling = payload.scheduling as {
      provisioningModel: string;
      instanceTerminationAction: string;
      maxRunDuration: { seconds: string };
    };
    assert.equal(scheduling.provisioningModel, 'SPOT');
    assert.equal(scheduling.instanceTerminationAction, 'DELETE');
    assert.equal(scheduling.maxRunDuration.seconds, '720');
    const items = (payload.metadata as { items: Array<{ key: string; value: string }> }).items;
    const script = items.find((i) => i.key === 'startup-script')?.value || '';
    assert.match(script, /shutdown -h now/);
    assert.match(script, /--gpus all/);
  });
});

describe('FrameGate Bilingual NL Intent Planner & Jira Workflow Gate', () => {
  it('plans video walkthrough + screenshots + Bitbucket PR delivery from Polish or English NL intent', () => {
    const plan = synthesizeExecutionPlanLocally({
      intent:
        'Odpal sim/amr-lidar, nagraj wideo przelotu kamery, zrób screenshoty Before/After i wystaw check na PR w Bitbuckecie',
      issueKey: 'ENG-142',
      sceneName: 'amr_warehouse_lidar',
      sla: DEFAULT_SLA,
      config: DEFAULT_GPU_CONFIG,
      originSurface: 'jira',
    });

    assert.equal(plan.workloadKind, 'video-flythrough');
    assert.equal(plan.packaging.sourceRef, 'sim/amr-lidar');
    assert.ok(plan.requestedArtifacts.includes('video'));
    assert.ok(plan.requestedArtifacts.includes('screenshots'));
    assert.ok(plan.deliveryTargets.includes('bitbucket-merge-check'));
    assert.ok(plan.deliveryTargets.includes('jira-workflow-gate'));
  });

  it('plans CUDA / vLLM benchmark with p50-p99 latency percentiles and zero game visuals', () => {
    const plan = synthesizeExecutionPlanLocally({
      intent:
        'Benchmark vLLM Llama-3-8B AWQ on Spot L4 for feat/awq-kernel, compute token throughput, p99 latency, and TFLOPS',
      issueKey: 'ML-88',
      sceneName: 'vllm_llama3_8b',
      sla: DEFAULT_SLA,
      config: DEFAULT_GPU_CONFIG,
      originSurface: 'rovo',
    });

    assert.equal(plan.workloadKind, 'cuda-compute');
    assert.equal(plan.packaging.sourceRef, 'feat/awq-kernel');
    assert.ok(plan.requestedArtifacts.includes('compute-metrics'));
    assert.equal(plan.requestedArtifacts.includes('screenshots'), false);

    const run = createSandboxBenchmarkRun({
      issueKey: 'ML-88',
      buildId: plan.packaging.sourceRef,
      sceneName: 'vllm_llama3_8b',
      sla: DEFAULT_SLA,
      intent: plan.intent,
      plan,
    });
    assert.equal(run.status, 'SHIP');
    assert.equal(run.computeResults?.p99LatencyMs, 31.2);
    assert.ok((run.consoleLines || []).length >= 4);
  });

  it('blocks Jira transition to Done on unverified or BLOCKED GPU run and allows on SHIP', () => {
    const emptyGate = evaluateWorkflowTransitionGate('ENG-142', [], DEFAULT_SLA);
    assert.equal(emptyGate.result, false);
    assert.match(emptyGate.errorMessage || '', /BLOCKED/);

    const blockedRun = createSandboxBenchmarkRun({
      issueKey: 'ENG-142',
      buildId: 'build-141',
      sceneName: 'harbor_dock_pbr',
      sla: DEFAULT_SLA,
    });
    const blockedGate = evaluateWorkflowTransitionGate('ENG-142', [blockedRun], DEFAULT_SLA);
    assert.equal(blockedGate.result, false);
    assert.match(blockedGate.errorMessage || '', /BLOCKED/);

    const shipRun = createSandboxBenchmarkRun({
      issueKey: 'ENG-142',
      buildId: 'fix/water-ssr',
      sceneName: 'harbor_dock_pbr',
      sla: DEFAULT_SLA,
    });
    const shipGate = evaluateWorkflowTransitionGate('ENG-142', [shipRun, blockedRun], DEFAULT_SLA);
    assert.equal(shipGate.result, true);
  });
});
