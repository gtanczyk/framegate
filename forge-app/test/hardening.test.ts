import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  benchTimeoutSec,
  buildRunnerStartupScript,
  buildSpotGpuInstancePayload,
  candidateZones,
  CPU_VM_SOURCE_IMAGE,
  describeOperationError,
  dispatchGcpSpotGpuRun,
  isZoneStockout,
  waitForZoneOperation,
} from '../src/gcp/computeClient';
import { evaluateGpuQuota } from '../src/gcp/quotaCheck';
import { staleRunReason, CALLBACK_GRACE_SECONDS } from '../src/runs/staleRuns';
import { DEFAULT_GPU_CONFIG } from '../src/storage/store';
import { generateKeyPairSync } from 'node:crypto';
import type { GpuBenchmarkRun } from '../src/types';

const QUOTA_ERROR = {
  name: 'operation-1',
  status: 'DONE' as const,
  error: {
    errors: [{ code: 'QUOTA_EXCEEDED', message: "Quota 'GPUS_ALL_REGIONS' exceeded. Limit: 0.0 globally." }],
  },
};

describe('FrameGate VM launch reports asynchronous GCP rejections', () => {
  it('describes a failed operation and ignores a successful one', () => {
    assert.match(describeOperationError(QUOTA_ERROR) || '', /QUOTA_EXCEEDED: Quota 'GPUS_ALL_REGIONS'/);
    assert.equal(describeOperationError({ name: 'op', status: 'DONE' }), undefined);
  });

  it('polls a pending insert operation and throws when GCP rejects the VM', async () => {
    const realFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify(QUOTA_ERROR), { status: 200 });
    }) as typeof fetch;
    try {
      await assert.rejects(
        waitForZoneOperation({
          token: 't',
          projectId: 'p',
          zone: 'us-central1-a',
          operation: { name: 'operation-1', status: 'RUNNING' },
          pollMs: 1,
        }),
        /GCP rejected the VM: QUOTA_EXCEEDED/
      );
      assert.equal(calls.length, 1);
      assert.match(calls[0], /zones\/us-central1-a\/operations\/operation-1\/wait$/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('resolves when the operation finishes without errors', async () => {
    await waitForZoneOperation({
      token: 't',
      projectId: 'p',
      zone: 'z',
      operation: { name: 'op', status: 'DONE' },
    });
  });
});

describe('FrameGate stale run reaper', () => {
  const base: GpuBenchmarkRun = {
    runId: 'run-1',
    issueKey: 'AG-10',
    buildId: 'main',
    sceneName: 's',
    status: 'RUNNING',
    phase: 'executing',
    avgFps: 0,
    onePercentLowFps: 0,
    peakVramGb: 0,
    shaderErrors: 0,
    durationSec: 0,
    estimatedCostUsd: 0,
    fpsSeries: [],
    summary: '',
    vmInstanceName: 'fg-ag10-y-4e47',
    createdAt: '2026-11-14T18:41:00Z',
  } as unknown as GpuBenchmarkRun;
  const config = { defaultTtlMinutes: 6 };
  const start = Date.parse(base.createdAt);

  it('keeps an executing run alive until TTL plus the callback grace period', () => {
    assert.equal(staleRunReason(base, config, start + (360 + CALLBACK_GRACE_SECONDS - 5) * 1000), undefined);
  });

  it('blocks an executing run whose VM is past TTL without a callback', () => {
    const reason = staleRunReason(base, config, start + (360 + CALLBACK_GRACE_SECONDS + 5) * 1000);
    assert.match(reason || '', /No result from VM fg-ag10-y-4e47 within its 360s hard TTL/);
  });

  it('ignores finished runs and blocks runs stuck in planning', () => {
    assert.equal(staleRunReason({ ...base, status: 'BLOCK' }, config, start + 1e9), undefined);
    const planning = { ...base, phase: 'planning' as const, vmInstanceName: undefined };
    assert.equal(staleRunReason(planning, config, start + 60_000), undefined);
    assert.match(staleRunReason(planning, config, start + 16 * 60_000) || '', /never left planning/);
  });
});

describe('FrameGate GPU quota pre-flight', () => {
  it('fails when GPUS_ALL_REGIONS is 0 even if the regional quota is free', () => {
    const res = evaluateGpuQuota({
      gpuType: 'nvidia-tesla-t4',
      region: 'us-central1',
      projectQuotas: [{ metric: 'GPUS_ALL_REGIONS', limit: 0, usage: 0 }],
      regionQuotas: [{ metric: 'PREEMPTIBLE_NVIDIA_T4_GPUS', limit: 1, usage: 0 }],
    });
    assert.equal(res.ok, false);
    assert.match(res.message, /GPUS_ALL_REGIONS is 0/);
  });

  it('fails when the regional Spot quota for the tier is used up', () => {
    const res = evaluateGpuQuota({
      gpuType: 'nvidia-l4',
      region: 'us-central1',
      projectQuotas: [{ metric: 'GPUS_ALL_REGIONS', limit: 4, usage: 0 }],
      regionQuotas: [{ metric: 'PREEMPTIBLE_NVIDIA_L4_GPUS', limit: 1, usage: 1 }],
    });
    assert.equal(res.ok, false);
    assert.match(res.message, /PREEMPTIBLE_NVIDIA_L4_GPUS in us-central1 is 1/);
  });

  it('passes with free global and regional quota', () => {
    const res = evaluateGpuQuota({
      gpuType: 'nvidia-tesla-t4',
      region: 'us-central1',
      projectQuotas: [{ metric: 'GPUS_ALL_REGIONS', limit: 1, usage: 0 }],
      regionQuotas: [{ metric: 'PREEMPTIBLE_NVIDIA_T4_GPUS', limit: 1, usage: 0 }],
    });
    assert.equal(res.ok, true);
    assert.match(res.message, /GPUS_ALL_REGIONS free: 1/);
  });
});

describe('FrameGate CPU tier (software Vulkan)', () => {
  it('launches a plain Ubuntu Spot VM without GPU, driver metadata or --gpus', () => {
    const payload = buildSpotGpuInstancePayload({
      config: {
        ...DEFAULT_GPU_CONFIG,
        gcpProjectId: 'p',
        gpuType: 'cpu-software',
        machineType: 'e2-standard-4',
      },
      instanceName: 'fg-ag10-abc',
      runId: 'run-abc',
      issueKey: 'AG-10',
      buildId: 'main',
      sceneName: 's',
      callbackUrl: 'https://x',
      callbackSecret: 'sec',
    });
    assert.equal(payload.guestAccelerators, undefined);
    const disk = (payload.disks as Array<{ initializeParams: { sourceImage: string; diskSizeGb: string } }>)[0];
    assert.equal(disk.initializeParams.sourceImage, CPU_VM_SOURCE_IMAGE);
    assert.equal(disk.initializeParams.diskSizeGb, '30');
    const items = (payload.metadata as { items: Array<{ key: string; value: string }> }).items;
    assert.equal(items.some((i) => i.key === 'install-nvidia-driver'), false);
    const script = items.find((i) => i.key === 'framegate-main')?.value || '';
    assert.doesNotMatch(script, /--gpus all/);
    assert.doesNotMatch(script, /nvidia-smi/);
    assert.match(script, /apt-get install -y -qq docker.io/);
    assert.match(script, /GPU_HOURLY_USD='0.04'/);
  });
});

describe('FrameGate runner time budget', () => {
  it('reports a stalled run from the host watchdog and on Spot preemption', () => {
    const payload = buildSpotGpuInstancePayload({
      config: { ...DEFAULT_GPU_CONFIG, defaultTtlMinutes: 25 },
      instanceName: 'fg-x',
      runId: 'r',
      issueKey: 'AG-10',
      buildId: 'main',
      sceneName: 's',
      callbackUrl: 'https://x',
      callbackSecret: 'sec',
      projectRepoToken: 'tok',
    });
    const items = (payload.metadata as { items: Array<{ key: string; value: string }> }).items;
    const startup = items.find((i) => i.key === 'framegate-main')?.value || '';
    const shutdown = items.find((i) => i.key === 'shutdown-script')?.value || '';
    assert.match(startup, /sleep \$\(\( 25 \* 60 - 75 \)\)/);
    assert.match(startup, /stage image-pull/);
    assert.match(startup, /--name framegate-runner/);
    // The report file for the shutdown script carries only what the callback needs.
    assert.match(startup, /declare -p RUN_ID ISSUE_KEY CALLBACK_URL CALLBACK_SECRET;/);
    assert.match(shutdown, /instance\/preempted/);
    assert.match(shutdown, /Spot VM was preempted/);
  });

  it('keeps the Godot timeout inside the VM TTL', () => {
    assert.equal(benchTimeoutSec(15, true), 600);
    assert.equal(benchTimeoutSec(10, false), 300);
    assert.equal(benchTimeoutSec(5, false), 150);
    assert.equal(benchTimeoutSec(2, true), 60);
  });

  it('shrinks the scene benchmark for the CPU tier and exports the timeout', () => {
    const script = buildRunnerStartupScript({
      config: { ...DEFAULT_GPU_CONFIG, gpuType: 'cpu-software', machineType: 'e2-standard-4', defaultTtlMinutes: 15 },
      runId: 'r',
      issueKey: 'AG-10',
      buildId: 'main',
      sceneName: 's',
      callbackUrl: 'https://x',
      callbackSecret: 'sec',
      plan: { workloadKind: '3d-scene-benchmark', benchmark: { resolution: '1920x1080', frames: 600 } },
    });
    assert.match(script, /FRAMEGATE_BENCH_TIMEOUT_SEC='600'/);
    assert.match(script, /export FRAMEGATE_DEADLINE_EPOCH=\$\(\( \$\(date \+%s\) \+ 15 \* 60 - 120 \)\)/);
    assert.match(script, /-e FRAMEGATE_DEADLINE_EPOCH "\$RUNNER_IMAGE"/);
    const b64 = /PLAN_JSON_B64='([^']*)'/.exec(script)?.[1] || '';
    const plan = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    assert.equal(plan.benchmark.resolution, '640x360');
    assert.equal(plan.benchmark.frames, 120);
  });
});


describe('FrameGate Spot stock-out zone fallback', () => {
  it('orders zones: configured, same region, then other regions', () => {
    assert.deepEqual(candidateZones({ gcpZone: 'europe-west4-a', gpuType: 'nvidia-l4' }), [
      'europe-west4-a', 'europe-west4-b', 'europe-west4-c', 'us-central1-a', 'us-central1-b', 'us-central1-c',
    ]);
    assert.deepEqual(candidateZones({ gcpZone: 'asia-east1-a', gpuType: 'cpu-software' }), ['asia-east1-a']);
    assert.ok(isZoneStockout("GCP rejected the VM: ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS: The zone 'x' does not have enough resources available"));
    assert.ok(!isZoneStockout("GCP rejected the VM: QUOTA_EXCEEDED: Quota 'GPUS_ALL_REGIONS' exceeded."));
  });

  it('moves to the next zone on a stock-out and reports the zone it used', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const sa = JSON.stringify({
      client_email: 'fg@p.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: 'https://oauth2.example/token',
    });
    const realFetch = globalThis.fetch;
    const inserts: string[] = [];
    globalThis.fetch = (async (url: string) => {
      const u = String(url);
      if (u.startsWith('https://oauth2.example')) return new Response(JSON.stringify({ access_token: 't' }));
      inserts.push(u);
      const stockout = u.includes('/zones/europe-west4-a/') || u.includes('/zones/europe-west4-b/');
      const op = stockout
        ? { name: 'op', status: 'DONE', error: { errors: [{ code: 'ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS', message: 'does not have enough resources available' }] } }
        : { name: 'op', status: 'DONE' };
      return new Response(JSON.stringify(op));
    }) as typeof fetch;
    try {
      const res = await dispatchGcpSpotGpuRun({
        config: { ...DEFAULT_GPU_CONFIG, gcpProjectId: 'p', gcpZone: 'europe-west4-a', gpuType: 'nvidia-l4', machineType: 'g2-standard-4' },
        serviceAccountRaw: sa,
        runId: 'run-abc123',
        issueKey: 'AG-10',
        buildId: 'b',
        sceneName: 's',
        callbackUrl: 'https://cb',
        callbackSecret: 'k',
      });
      assert.equal(res.zone, 'europe-west4-c');
      assert.deepEqual(res.triedZones, ['europe-west4-a', 'europe-west4-b', 'europe-west4-c']);
      assert.equal(inserts.length, 3);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('FrameGate runner diagnostic mode', () => {
  it('only passes the known gpu-probe mode to the runner', async () => {
    const { runnerDiagMode } = await import('../src/gcp/computeClient');
    assert.equal(runnerDiagMode({ FRAMEGATE_RUNNER_DIAG: 'gpu-probe' }), 'gpu-probe');
    assert.equal(runnerDiagMode({ FRAMEGATE_RUNNER_DIAG: 'off' }), '');
    assert.equal(runnerDiagMode({}), '');
  });
});

describe('FrameGate VM serial console', () => {
  it('cleans serial text and throttles refreshes per run', async () => {
    const { cleanSerialText } = await import('../src/gcp/computeClient');
    const { serialRefreshDue, serialExcerpt } = await import('../src/runs/serialLog');
    assert.equal(cleanSerialText('\u001b[0;32m OK \u001b[0m boot\r\n'), ' OK  boot\n');
    const base = { runId: 'r', issueKey: 'AG-10', mode: 'gcp', status: 'RUNNING', vmInstanceName: 'fg-x' } as never;
    const now = Date.parse('2026-12-15T12:00:00Z');
    assert.equal(serialRefreshDue(base, now), true);
    assert.equal(serialRefreshDue({ ...(base as object), serialFetchedAt: '2026-12-15T11:59:30Z' } as never, now), false);
    assert.equal(serialRefreshDue({ ...(base as object), serialFetchedAt: '2026-12-15T11:59:00Z' } as never, now), true);
    assert.equal(serialRefreshDue({ ...(base as object), status: 'BLOCK' } as never, now), false);
    assert.equal(serialExcerpt('a\nb\nc'), 'a | b | c');
  });
});

describe('FrameGate serial digest', () => {
  it('keeps startup-script lines from early boot plus the latest lines', async () => {
    const { serialDigest } = await import('../src/gcp/computeClient');
    const early = ['boot a', 'google_metadata_script_runner: startup-script: [framegate] stage: image-pull', 'boot b'];
    const late = Array.from({ length: 30 }, (_, i) => `late ${i}`);
    const out = serialDigest([...early, ...late].join('\n'), 6000);
    assert.match(out, /stage: image-pull/);
    assert.doesNotMatch(out, /boot a/);
    assert.match(out, /late 29$/);
  });
});

describe('FrameGate startup launcher', () => {
  it('starts the host script from metadata in its own systemd unit, once', async () => {
    const { STARTUP_LAUNCHER, buildSpotGpuInstancePayload } = await import('../src/gcp/computeClient');
    const payload = buildSpotGpuInstancePayload({
      config: { ...DEFAULT_GPU_CONFIG },
      instanceName: 'fg-x',
      runId: 'r',
      issueKey: 'AG-10',
      buildId: 'main',
      sceneName: 's',
      callbackUrl: 'https://x',
      callbackSecret: 'sec',
    });
    const items = (payload.metadata as { items: Array<{ key: string; value: string }> }).items;
    assert.equal(items.find((i) => i.key === 'startup-script')?.value, STARTUP_LAUNCHER);
    assert.match(items.find((i) => i.key === 'framegate-main')?.value || '', /docker run/);
    assert.match(STARTUP_LAUNCHER, /attributes\/framegate-main/);
    assert.match(STARTUP_LAUNCHER, /systemd-run --unit=framegate-main/);
    assert.match(STARTUP_LAUNCHER, /\/run\/framegate-launched/);
  });
});

describe('CommonJS bundle safety', () => {
  it('no source file shadows the CommonJS `exports`/`module`/`require` bindings', async () => {
    // Forge bundles to CommonJS, where `export const X` compiles to `exports.X`. A local named
    // `exports` then makes every `${X}` in that scope render "undefined" (tsx tests do not see it).
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    for (const file of walk(join(__dirname, '..', 'src'))) {
      const src = readFileSync(file, 'utf8');
      assert.doesNotMatch(src, /\b(const|let|var)\s+(exports|module|require)\b/, file);
    }
  });
});
