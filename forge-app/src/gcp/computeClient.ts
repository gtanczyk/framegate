import { createSign, createHmac, timingSafeEqual } from 'node:crypto';
import { GpuConfig } from '../types';

interface ServiceAccountJson {
  client_email: string;
  private_key: string;
  token_uri?: string;
  project_id?: string;
}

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
  const { config, runId, issueKey, buildId, sceneName, callbackUrl, callbackSecret, plan } = params;
  const planB64 = plan ? Buffer.from(JSON.stringify(plan), 'utf8').toString('base64') : '';
  const ttlMinutes = Math.max(1, Number(config.defaultTtlMinutes) || 10);
  const hourlyUsd = config.machineType.startsWith('g2-') ? 0.28 : 0.18;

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
    NVIDIA_DRIVER_CAPABILITIES: 'all',
  };
  const exports = Object.entries(env)
    .map(([k, v]) => `export ${k}=${shellQuote(v)}`)
    .join('\n');
  const dockerEnv = Object.keys(env)
    .map((k) => `-e ${k}`)
    .join(' ');

  return `#!/bin/bash
set -uo pipefail
# Hard TTL safety timer: the VM powers off even if the container hangs.
nohup bash -c "sleep $(( ${ttlMinutes} * 60 )) && shutdown -h now" >/dev/null 2>&1 &

${exports}
RUNNER_IMAGE=${shellQuote(config.runnerImage)}

report_failure() {
  # The runner posts its own errors; this covers failures before it could start.
  local body sig
  body=$(printf '{"runId":"%s","issueKey":"%s","error":"%s","vmTerminated":true}' "$RUN_ID" "$ISSUE_KEY" "$1")
  sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$CALLBACK_SECRET" | awk '{print $NF}')
  curl -sS -m 30 -X POST "$CALLBACK_URL" -H 'Content-Type: application/json' \\
    -H "X-Framegate-Signature: $sig" --data-binary "$body" || true
}

# Wait for the NVIDIA driver (installed on first boot on some images).
for i in $(seq 1 60); do nvidia-smi >/dev/null 2>&1 && break; sleep 5; done
if ! nvidia-smi >/dev/null 2>&1; then
  report_failure "GPU VM booted but nvidia-smi is not available (driver missing on the boot image)."
  shutdown -h now; exit 1
fi
if ! docker info 2>/dev/null | grep -qi nvidia; then
  nvidia-ctk runtime configure --runtime=docker >/dev/null 2>&1 && systemctl restart docker || true
fi

if ! docker pull "$RUNNER_IMAGE"; then
  report_failure "Could not pull runner image $RUNNER_IMAGE (is the package public / the name correct?)."
  shutdown -h now; exit 1
fi

docker run --rm --gpus all ${dockerEnv} "$RUNNER_IMAGE"
rc=$?
# The runner exits 0 once its callback (success or failure) was delivered.
if [ "$rc" -ne 0 ]; then
  report_failure "Runner container exited with code $rc before delivering results."
fi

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
          diskSizeGb: '100',
          sourceImage: config.vmSourceImage || DEFAULT_VM_SOURCE_IMAGE,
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
        { key: 'install-nvidia-driver', value: 'True' },
        { key: 'startup-script', value: startupScript },
      ],
    },
    labels: {
      managed_by: 'framegate-forge',
      issue_key: issueKey.toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
    },
  };

  // g2-standard-* already includes an attached NVIDIA L4 GPU; n1-standard-* attaches guestAccelerators explicitly
  if (config.machineType.startsWith('n1-')) {
    baseBody.guestAccelerators = [
      {
        acceleratorCount: 1,
        acceleratorType: `zones/${config.gcpZone}/acceleratorTypes/${config.gpuType}`,
      },
    ];
  }

  return baseBody;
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
}): Promise<{ instanceName: string }> {
  const token = await mintGcpAccessToken(params.serviceAccountRaw);
  const sanitizedKey = params.issueKey.toLowerCase().replace(/[^a-z0-9]/g, '');
  const instanceName = `fg-${sanitizedKey}-${params.runId.slice(-6)}`.slice(0, 60);

  const body = buildSpotGpuInstancePayload({
    ...params,
    instanceName,
  });

  const url = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
    params.config.gcpProjectId
  )}/zones/${encodeURIComponent(params.config.gcpZone)}/instances`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GCP Compute Engine API returned ${res.status}: ${errText}`);
  }

  return { instanceName };
}

export async function deleteGcpGpuInstance(params: {
  config: GpuConfig;
  serviceAccountRaw: string;
  instanceName: string;
}): Promise<void> {
  const token = await mintGcpAccessToken(params.serviceAccountRaw);
  const url = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
    params.config.gcpProjectId
  )}/zones/${encodeURIComponent(params.config.gcpZone)}/instances/${encodeURIComponent(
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
