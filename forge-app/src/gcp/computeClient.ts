import { createSign, createHmac, timingSafeEqual } from 'node:crypto';
import { GpuConfig } from '../types';

interface ServiceAccountJson {
  client_email: string;
  private_key: string;
  token_uri?: string;
  project_id?: string;
}

/** CPU-only tier: no GPU attached, Godot renders on lavapipe (software Vulkan). */
export function isCpuTier(config: Pick<GpuConfig, 'gpuType'>): boolean {
  return config.gpuType === 'cpu-software';
}

/** Rough Spot price per VM-hour, used for estimates (the runner reports real duration). */
export function vmHourlyUsd(config: Pick<GpuConfig, 'gpuType' | 'machineType'>): number {
  if (isCpuTier(config)) return 0.04;
  return config.machineType.startsWith('g2-') ? 0.28 : 0.18;
}

/** Plain Ubuntu boot image for the CPU tier; Docker is installed by the startup script. */
export const CPU_VM_SOURCE_IMAGE = 'projects/ubuntu-os-cloud/global/images/family/ubuntu-2204-lts';

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Mints a short-lived Google OAuth2 access token from a GCP Service Account JSON key
 * using Node's native crypto module (no heavyweight SDK required inside Forge).
 */
export async function mintGcpAccessToken(serviceAccountRaw: string): Promise<string> {
  const sa = JSON.parse(serviceAccountRaw) as ServiceAccountJson;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Invalid GCP Service Account JSON (missing client_email or private_key).');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const unsignedJwt = `${header}.${claimSet}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsignedJwt}.${signature}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GCP OAuth2 token exchange failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

export function signCallbackPayload(payloadRaw: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadRaw).digest('hex');
}

export function verifyCallbackSignature(payloadRaw: string, signatureHex: string, secret: string): boolean {
  if (!signatureHex || !secret) return false;
  const expected = signCallbackPayload(payloadRaw, secret);
  const a = Buffer.from(signatureHex, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Single-quotes a value for safe use in the VM's bash startup script. */
export function shellQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const DEFAULT_VM_SOURCE_IMAGE =
  'projects/deeplearning-platform-release/global/images/family/common-cu129-ubuntu-2204-nvidia-580';

/** Seconds of VM life reserved for boot, Docker setup, image pull and the callback. */
const HOST_OVERHEAD_SEC = { gpu: 150, cpu: 300 };

/**
 * A healthy GPU renders the default 720-frame benchmark in well under a minute, so a single
 * Godot invocation that runs longer than this is treated as hung instead of eating the TTL.
 */
const GPU_BENCH_HANG_SEC = 300;

/** Seconds before the hard TTL the runner must have finished, so its callback still gets out. */
export const RUNNER_DEADLINE_MARGIN_SEC = 120;

/** Seconds before the hard TTL the host watchdog reports a run the runner never finished. */
export const HOST_WATCHDOG_MARGIN_SEC = 75;

/**
 * GCE runs this on Spot preemption and on the TTL power-off. If the run never reported,
 * it posts why (preempted or stopped) with the host stage and log tail.
 */
export const SHUTDOWN_SCRIPT = `#!/bin/bash
[ -f /run/framegate-done ] || [ ! -f /run/framegate-report.sh ] && exit 0
source /run/framegate-report.sh
preempted=$(curl -s -m 5 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/preempted || true)
if [ "$preempted" = "TRUE" ]; then
  report_stalled "Spot VM was preempted by GCP before the run finished"
else
  report_stalled "VM shut down (TTL) before the run finished"
fi
`;

/** Per-Godot-invocation timeout that leaves room for the callback before the hard TTL. */
export function benchTimeoutSec(ttlMinutes: number, cpuTier: boolean): number {
  const budget = ttlMinutes * 60 - (cpuTier ? HOST_OVERHEAD_SEC.cpu : HOST_OVERHEAD_SEC.gpu);
  const capped = cpuTier ? budget : Math.min(budget, GPU_BENCH_HANG_SEC);
  return Math.max(60, Math.floor(capped));
}

/**
 * Software Vulkan renders a 1080p scene at a few FPS, so the CPU tier benchmarks a short,
 * low-resolution pass instead of the GPU defaults (1920x1080, 120 + 600 frames).
 */
export const CPU_BENCHMARK = { resolution: '640x360', warmupFrames: 20, frames: 120, videoSeconds: 2 };

export function withCpuBenchmarkBudget(plan: unknown): unknown {
  if (!plan || typeof plan !== 'object') return plan;
  const p = plan as { workloadKind?: string; benchmark?: Record<string, unknown> };
  if (p.workloadKind && p.workloadKind !== '3d-scene-benchmark') return plan;
  return { ...p, benchmark: { ...(p.benchmark || {}), ...CPU_BENCHMARK } };
}

const GPU_HOST_SETUP = `# Wait for the NVIDIA driver (installed on first boot on some images).
for i in $(seq 1 60); do nvidia-smi >/dev/null 2>&1 && break; sleep 5; done
if ! nvidia-smi >/dev/null 2>&1; then
  report_failure "GPU VM booted but nvidia-smi is not available (driver missing on the boot image)."
  shutdown -h now; exit 1
fi
# Some GPU boot images ship the driver but not Docker / the NVIDIA container toolkit.
export DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null 2>&1; then
  for i in 1 2 3; do apt-get update -qq && apt-get install -y -qq docker.io && break; sleep 5; done
  systemctl start docker || true
fi
if ! command -v docker >/dev/null 2>&1; then
  report_failure "GPU VM booted but Docker could not be installed."
  shutdown -h now; exit 1
fi
if ! command -v nvidia-ctk >/dev/null 2>&1; then
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
    | gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
    > /etc/apt/sources.list.d/nvidia-container-toolkit.list
  for i in 1 2 3; do apt-get update -qq && apt-get install -y -qq nvidia-container-toolkit && break; sleep 5; done
fi
if ! docker info 2>/dev/null | grep -qi nvidia; then
  nvidia-ctk runtime configure --runtime=docker >/dev/null 2>&1 && systemctl restart docker || true
fi
if ! docker info 2>/dev/null | grep -qi nvidia; then
  report_failure "GPU VM booted but the NVIDIA container runtime is not available to Docker."
  shutdown -h now; exit 1
fi
`;

const CPU_HOST_SETUP = `# CPU tier: no GPU. Install Docker on the stock Ubuntu image if it is missing.
if ! command -v docker >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  for i in 1 2 3; do apt-get update -qq && apt-get install -y -qq docker.io && break; sleep 5; done
  systemctl start docker || true
fi
if ! command -v docker >/dev/null 2>&1; then
  report_failure "CPU VM booted but Docker could not be installed."
  shutdown -h now; exit 1
fi
`;

/** Runner diagnostic mode set by the operator as a Forge variable; anything unknown means off. */
export function runnerDiagMode(env: Record<string, string | undefined> = process.env): string {
  const mode = (env.FRAMEGATE_RUNNER_DIAG || '').trim();
  return mode === 'gpu-probe' ? mode : '';
}

/**
 * Startup script that runs the FrameGate host script (metadata key `framegate-main`) as its own
 * transient systemd unit. Guest agents launch startup scripts more than once and stop the
 * runner's unit after boot, killing a long-running script with it; the marker file makes the
 * second launch a no-op.
 */
export const STARTUP_LAUNCHER = `#!/bin/bash
serial() { echo "[framegate] $*" > /dev/ttyS0 2>/dev/null || true; }
# mkdir is atomic: of two concurrent launches only one gets past this line.
mkdir /run/framegate-launched 2>/dev/null || { serial "launcher: already started, skipping"; exit 0; }
for i in 1 2 3 4 5; do
  curl -sf -H 'Metadata-Flavor: Google' \\
    http://metadata.google.internal/computeMetadata/v1/instance/attributes/framegate-main \\
    -o /run/framegate-main.sh && break
  sleep 2
done
chmod 700 /run/framegate-main.sh 2>/dev/null
if [ ! -s /run/framegate-main.sh ]; then serial "launcher: could not read framegate-main from metadata"; exit 1; fi
systemd-run --unit=framegate-main --collect -p KillMode=process /bin/bash /run/framegate-main.sh \\
  && serial "launcher: started framegate-main unit" \\
  || { serial "launcher: systemd-run failed, running inline"; nohup /bin/bash /run/framegate-main.sh >/dev/null 2>&1 & }
`;

export function buildRunnerStartupScript(params: {
  config: GpuConfig;
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
  callbackUrl: string;
  callbackSecret: string;
  plan?: unknown;
  projectRepoToken?: string;
}): string {
  const { config, runId, issueKey, buildId, sceneName, callbackUrl, callbackSecret } = params;
  const plan = isCpuTier(config) ? withCpuBenchmarkBudget(params.plan) : params.plan;
  const planB64 = plan ? Buffer.from(JSON.stringify(plan), 'utf8').toString('base64') : '';
  const ttlMinutes = Math.max(1, Number(config.defaultTtlMinutes) || 10);
  const hourlyUsd = vmHourlyUsd(config);
  const cpuTier = isCpuTier(config);

  // Every value is single-quoted: issue summaries and intents are user-controlled text.
  const env: Record<string, string> = {
    RUN_ID: runId,
    ISSUE_KEY: issueKey,
    BUILD_ID: buildId,
    SCENE_NAME: sceneName,
    PLAN_JSON_B64: planB64,
    CALLBACK_URL: callbackUrl,
    CALLBACK_SECRET: callbackSecret,
    PROJECT_REPO_URL: config.projectRepoUrl || '',
    PROJECT_SUBDIR: config.projectSubdir || '',
    PROJECT_REPO_TOKEN: params.projectRepoToken || '',
    GPU_HOURLY_USD: String(hourlyUsd),
    // Godot must give up (and report) before the hypervisor deletes the VM at its TTL.
    FRAMEGATE_BENCH_TIMEOUT_SEC: String(benchTimeoutSec(ttlMinutes, cpuTier)),
    NVIDIA_DRIVER_CAPABILITIES: 'all',
    // Operator diagnostics (Forge variable FRAMEGATE_RUNNER_DIAG): 'gpu-probe' skips Xorg and Godot.
    FRAMEGATE_DIAG: runnerDiagMode(),
  };
  const envExports = Object.entries(env)
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join('\n');
  const dockerEnv = Object.keys(env)
    .map((k) => `-e ${k}`)
    .join(' ');

  return `#!/bin/bash
set -uo pipefail
# Boot diagnostics on the serial console: FrameGate reads it while the VM lives, even if
# nothing else (callback, Cloud Logging) gets out. Never print secrets here.
serial() { echo "[framegate] $*" > /dev/ttyS0 2>/dev/null || true; }
trap 'rc=$?; serial "startup script exit $rc at line $LINENO: \${BASH_COMMAND:0:160}"' EXIT
serial "startup script started (bash \${BASH_VERSION:-?}, uid $(id -u))"
# Hard TTL safety timer: the VM powers off even if the container hangs.
nohup bash -c "sleep $(( ${ttlMinutes} * 60 )) && shutdown -h now" >/dev/null 2>&1 &

${envExports}
# Absolute deadline (VM boot + TTL - margin): the runner caps every step by it and reports
# a failure with its logs instead of being cut off by the TTL power-off.
export FRAMEGATE_DEADLINE_EPOCH=$(( $(date +%s) + ${ttlMinutes} * 60 - ${RUNNER_DEADLINE_MARGIN_SEC} ))
RUNNER_IMAGE=${shellQuote(config.runnerImage)}

# Host log: the watchdog and the shutdown script quote its tail when the runner never reports.
exec > >(tee -a /var/log/framegate-host.log) 2>&1

report_failure() {
  # The runner posts its own errors; this covers failures before it could start.
  [ -f /run/framegate-done ] && return 0
  touch /run/framegate-done
  serial "reporting failure: \${1:0:300}"
  local body sig
  body=$(printf '{"runId":"%s","issueKey":"%s","error":"%s","vmTerminated":true}' "$RUN_ID" "$ISSUE_KEY" "$1")
  sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$CALLBACK_SECRET" | awk '{print $NF}')
  curl -sS -m 30 -X POST "$CALLBACK_URL" -H 'Content-Type: application/json' \\
    -H "X-Framegate-Signature: $sig" --data-binary "$body" || true
}

stage() { echo "$1" > /run/framegate-stage; echo "[framegate] stage: $1"; serial "stage: $1"; }

# One line of recent log, safe inside the JSON string report_failure builds.
log_tail() {
  { tail -n 12 /var/log/framegate-host.log 2>/dev/null
    docker logs --tail 12 framegate-runner 2>&1 || true; } \\
    | tr -d '"\\\\' | tr '\\n\\r\\t' '   ' | tr -cd '[:print:]' | tail -c 900
}

report_stalled() {
  report_failure "$1 (stage: $(cat /run/framegate-stage 2>/dev/null || echo unknown)). Last log: $(log_tail)"
}

# Everything the shutdown script needs to report a run that never delivered (Spot preemption, TTL).
(umask 077; declare -p RUN_ID ISSUE_KEY CALLBACK_URL CALLBACK_SECRET; declare -f report_failure log_tail report_stalled) > /run/framegate-report.sh 2>/dev/null

# Watchdog: shortly before the hard TTL, report whatever stage the host is stuck in.
( sleep $(( ${ttlMinutes} * 60 - ${HOST_WATCHDOG_MARGIN_SEC} ))
  if [ ! -f /run/framegate-done ]; then
    report_stalled "No result ${HOST_WATCHDOG_MARGIN_SEC}s before the ${ttlMinutes} min VM TTL"
    docker kill framegate-runner >/dev/null 2>&1 || true
  fi ) &
stage boot

stage host-setup
${cpuTier ? CPU_HOST_SETUP : GPU_HOST_SETUP}
stage image-pull
pulled=0
for i in 1 2 3; do
  if pull_log=$(docker pull "$RUNNER_IMAGE" 2>&1); then pulled=1; break; fi
  sleep 10
done
if [ "$pulled" -ne 1 ]; then
  # Keep the JSON body valid: last line of docker's output, without quotes or backslashes.
  pull_err=$(printf '%s' "$pull_log" | tail -n 1 | tr -d '"\\' | cut -c1-300)
  report_failure "Could not pull runner image $RUNNER_IMAGE: $pull_err"
  shutdown -h now; exit 1
fi

# GPU tier: the runner starts its own Xorg on the NVIDIA driver (Vulkan cannot present to Xvfb),
# which needs the host's /dev (nvidia*, tty). The VM is single-use and deleted after the run.
stage runner
docker run --rm --name framegate-runner ${cpuTier ? '' : '--gpus all --privileged '}${dockerEnv} -e FRAMEGATE_DEADLINE_EPOCH "$RUNNER_IMAGE"
rc=$?
# The runner exits 0 once its callback (success or failure) was delivered.
if [ "$rc" -ne 0 ]; then
  report_stalled "Runner container exited with code $rc before delivering results"
fi
touch /run/framegate-done

shutdown -h now
`;
}

export function buildSpotGpuInstancePayload(params: {
  config: GpuConfig;
  instanceName: string;
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
  callbackUrl: string;
  callbackSecret: string;
  plan?: unknown;
  projectRepoToken?: string;
}) {
  const { config, instanceName, issueKey } = params;
  const startupScript = buildRunnerStartupScript(params);
  const cpuTier = isCpuTier(config);
  const defaultImage = cpuTier ? CPU_VM_SOURCE_IMAGE : DEFAULT_VM_SOURCE_IMAGE;
  // A GPU boot image configured for the GPU tiers does not apply to the CPU tier.
  const sourceImage =
    cpuTier && (!config.vmSourceImage || config.vmSourceImage === DEFAULT_VM_SOURCE_IMAGE)
      ? CPU_VM_SOURCE_IMAGE
      : config.vmSourceImage || defaultImage;

  const baseBody: Record<string, unknown> = {
    name: instanceName,
    machineType: `zones/${config.gcpZone}/machineTypes/${config.machineType}`,
    scheduling: {
      provisioningModel: 'SPOT',
      instanceTerminationAction: 'DELETE',
      maxRunDuration: {
        seconds: String(Math.max(60, (config.defaultTtlMinutes || 10) * 60)),
      },
      onHostMaintenance: 'TERMINATE',
      automaticRestart: false,
    },
    disks: [
      {
        boot: true,
        autoDelete: true,
        initializeParams: {
          diskSizeGb: cpuTier ? '30' : '100',
          sourceImage,
        },
      },
    ],
    networkInterfaces: [
      {
        network: 'global/networks/default',
        accessConfigs: [{ name: 'External NAT', type: 'ONE_TO_ONE_NAT' }],
      },
    ],
    metadata: {
      items: [
        ...(cpuTier ? [] : [{ key: 'install-nvidia-driver', value: 'True' }]),
        // The GCE script runner stops its unit (and kills the script) shortly after boot on
        // current guest agents, so the startup script only launches the real one in its own unit.
        { key: 'startup-script', value: STARTUP_LAUNCHER },
        { key: 'framegate-main', value: startupScript },
        { key: 'shutdown-script', value: SHUTDOWN_SCRIPT },
      ],
    },
    labels: {
      managed_by: 'framegate-forge',
      issue_key: issueKey.toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
    },
  };

  // g2-standard-* already includes an attached NVIDIA L4 GPU; n1-standard-* attaches guestAccelerators explicitly
  if (!cpuTier && config.machineType.startsWith('n1-')) {
    baseBody.guestAccelerators = [
      {
        acceleratorCount: 1,
        acceleratorType: `zones/${config.gcpZone}/acceleratorTypes/${config.gpuType}`,
      },
    ];
  }

  return baseBody;
}

/** Zones where the GPU tiers are offered; tried in order when the configured zone has no Spot capacity. */
export const SPOT_GPU_FALLBACK_ZONES: Record<string, string[]> = {
  'nvidia-l4': ['us-central1-a', 'us-central1-b', 'us-central1-c', 'europe-west4-a', 'europe-west4-b', 'europe-west4-c'],
  'nvidia-tesla-t4': ['us-central1-a', 'us-central1-b', 'us-central1-c', 'europe-west4-a', 'europe-west4-b', 'europe-west4-c'],
};

/** Configured zone first, then the rest of its region, then the other known zones for the GPU type. */
export function candidateZones(config: Pick<GpuConfig, 'gcpZone' | 'gpuType'>): string[] {
  const primary = config.gcpZone.trim();
  const region = primary.replace(/-[a-z]$/, '');
  const known = SPOT_GPU_FALLBACK_ZONES[config.gpuType] || [];
  const sameRegion = known.filter((z) => z.startsWith(`${region}-`));
  const others = known.filter((z) => !z.startsWith(`${region}-`));
  return [...new Set([primary, ...sameRegion, ...others])];
}

/** Spot capacity errors: the request was valid, the zone just has no free hardware right now. */
export function isZoneStockout(message: string): boolean {
  return /ZONE_RESOURCE_POOL_EXHAUSTED|STOCKOUT|does not have enough resources available/.test(message);
}

export async function dispatchGcpSpotGpuRun(params: {
  config: GpuConfig;
  serviceAccountRaw: string;
  runId: string;
  issueKey: string;
  buildId: string;
  sceneName: string;
  callbackUrl: string;
  callbackSecret: string;
  plan?: unknown;
  projectRepoToken?: string;
}): Promise<{ instanceName: string; zone: string; triedZones: string[] }> {
  const token = await mintGcpAccessToken(params.serviceAccountRaw);
  const sanitizedKey = params.issueKey.toLowerCase().replace(/[^a-z0-9]/g, '');
  const instanceName = `fg-${sanitizedKey}-${params.runId.slice(-6)}`.slice(0, 60);
  const zones = candidateZones(params.config);
  const stockouts: string[] = [];

  for (const zone of zones) {
    const config = { ...params.config, gcpZone: zone };
    const body = buildSpotGpuInstancePayload({ ...params, config, instanceName });
    const url = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
      config.gcpProjectId
    )}/zones/${encodeURIComponent(zone)}/instances`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`GCP Compute Engine API returned ${res.status}: ${errText}`);
      }
      // instances.insert only accepts the request; quota, capacity and image errors arrive
      // asynchronously on the zone operation. Wait for it so a rejected VM fails the run.
      const operation = (await res.json().catch(() => ({}))) as ComputeOperation;
      await waitForZoneOperation({ token, projectId: config.gcpProjectId, zone, operation });
      return { instanceName, zone, triedZones: [...stockouts.map((s) => s.split(':')[0]), zone] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!isZoneStockout(message)) throw err;
      stockouts.push(`${zone}: no Spot capacity`);
    }
  }
  throw new Error(
    `GCP rejected the VM: no Spot ${params.config.gpuType} capacity in any zone (${stockouts.join('; ')}).`
  );
}

export interface ComputeOperation {
  name?: string;
  status?: 'PENDING' | 'RUNNING' | 'DONE';
  error?: { errors?: { code?: string; message?: string }[] };
}

/** Human-readable failure of a finished Compute Engine operation, or undefined when it succeeded. */
export function describeOperationError(op: ComputeOperation): string | undefined {
  const errors = op.error?.errors || [];
  if (errors.length === 0) return undefined;
  return errors.map((e) => [e.code, e.message].filter(Boolean).join(': ')).join('; ');
}

export async function waitForZoneOperation(params: {
  token: string;
  projectId: string;
  zone: string;
  operation: ComputeOperation;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<void> {
  let op = params.operation;
  const deadline = Date.now() + (params.timeoutMs ?? 90_000);
  while (op.status !== 'DONE' && op.name && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, params.pollMs ?? 3000));
    // operations/wait blocks server-side for up to ~2 minutes, returning early when DONE.
    const waitUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
      params.projectId
    )}/zones/${encodeURIComponent(params.zone)}/operations/${encodeURIComponent(op.name)}/wait`;
    const res = await fetch(waitUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}` },
    });
    if (!res.ok) {
      // Cannot observe the operation; do not fail a VM that may be booting fine.
      return;
    }
    op = (await res.json()) as ComputeOperation;
  }
  const failure = describeOperationError(op);
  if (failure) {
    throw new Error(`GCP rejected the VM: ${failure}`);
  }
}

export async function deleteGcpGpuInstance(params: {
  config: GpuConfig;
  serviceAccountRaw: string;
  instanceName: string;
  /** Zone the VM was actually created in (may differ from the configured one after a fallback). */
  zone?: string;
}): Promise<void> {
  const token = await mintGcpAccessToken(params.serviceAccountRaw);
  const url = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
    params.config.gcpProjectId
  )}/zones/${encodeURIComponent(params.zone || params.config.gcpZone)}/instances/${encodeURIComponent(
    params.instanceName
  )}`;

  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`Failed to terminate GCP Spot instance (${res.status}): ${errText}`);
  }
}

/**
 * Last `maxChars` of the VM's serial console (port 1): boot, startup script and runner output.
 * It is the only log that survives a hung guest, so the panel reads it while a run is RUNNING.
 * Returns undefined once the VM is gone (404).
 */
export async function fetchGcpSerialTail(params: {
  config: GpuConfig;
  serviceAccountRaw: string;
  instanceName: string;
  zone?: string;
  maxChars?: number;
}): Promise<string | undefined> {
  const token = await mintGcpAccessToken(params.serviceAccountRaw);
  const url = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
    params.config.gcpProjectId
  )}/zones/${encodeURIComponent(params.zone || params.config.gcpZone)}/instances/${encodeURIComponent(
    params.instanceName
  )}/serialPort?port=1`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return undefined;
  if (!res.ok) {
    throw new Error(`Could not read the VM serial console (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const body = (await res.json()) as { contents?: string };
  return serialDigest(cleanSerialText(body.contents || ''), params.maxChars ?? 6000);
}

const SERIAL_KEY_LINE =
  /startup-script|shutdown-script|metadata_script_runner|framegate|docker|nvidia|NVRM|Xid|panic|Out of memory|oom-kill|error|fail/i;

/**
 * Keeps what explains a run from a whole boot log: every startup-script / driver / docker /
 * error line, then the most recent lines, within `maxChars`.
 */
export function serialDigest(text: string, maxChars: number): string {
  const lines = text.split('\n').filter((l) => l.trim());
  const tail = lines.slice(-25);
  const key = lines.slice(0, -25).filter((l) => SERIAL_KEY_LINE.test(l)).map((l) => l.slice(0, 400));
  let keyText = key.join('\n');
  const tailText = tail.join('\n');
  const budget = Math.max(0, maxChars - tailText.length - 40);
  if (keyText.length > budget) keyText = keyText.slice(-budget);
  return keyText ? `${keyText}\n--- latest ---\n${tailText}` : tailText.slice(-maxChars);
}

/** Strips ANSI escapes and control characters from serial console text. */
export function cleanSerialText(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}
