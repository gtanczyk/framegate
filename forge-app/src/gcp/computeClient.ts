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
}) {
  const {
    config,
    instanceName,
    runId,
    issueKey,
    buildId,
    sceneName,
    callbackUrl,
    callbackSecret,
    plan,
  } = params;
  const planB64 = plan ? Buffer.from(JSON.stringify(plan), 'utf8').toString('base64') : '';

  const startupScript = `#!/bin/bash
set -euo pipefail
# Hard TTL safety timer (Zombie Killer) — ensures GPU VM shuts down even if container hangs
nohup bash -c "sleep $(( ${config.defaultTtlMinutes} * 60 )) && shutdown -h now" >/dev/null 2>&1 &

docker run --rm --gpus all \\
  -e RUN_ID="${runId}" \\
  -e ISSUE_KEY="${issueKey}" \\
  -e BUILD_ID="${buildId}" \\
  -e SCENE_NAME="${sceneName}" \\
  -e PLAN_JSON_B64="${planB64}" \\
  -e CALLBACK_URL="${callbackUrl}" \\
  -e CALLBACK_SECRET="${callbackSecret}" \\
  "${config.runnerImage}"

shutdown -h now
`;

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
          diskSizeGb: '50',
          sourceImage: 'projects/cos-cloud/global/images/family/cos-stable',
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
        { key: 'cos-metrics-enabled', value: 'true' },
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
