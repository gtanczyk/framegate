import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';
import {
  buildSandboxPrStatus,
  evaluateBitbucketMergeCheck,
  extractIssueAndBuildFromPr,
  PrContextSummary,
  RemoteGpuStatus,
  signBridgeMessage,
} from './prLogic';

const BRIDGE_URL_KEY = 'framegate:bb:jira-webtrigger-url';
const BRIDGE_SECRET_KEY = 'framegate:bb:hmac-secret';
const SANDBOX_CACHE_PREFIX = 'framegate:bb:sandbox-status:';

const resolver = new Resolver();

interface BitbucketMergeEvent {
  workspace?: { uuid?: string };
  repository?: { uuid?: string };
  pullrequest?: { id?: number | string };
}

async function fetchPrMetadata(
  workspaceUuid?: string,
  repoUuid?: string,
  prId?: number | string
): Promise<PrContextSummary> {
  if (!workspaceUuid || !repoUuid || !prId) {
    return extractIssueAndBuildFromPr({
      title: '[GAME-142] Optimize volumetric swamp water shader (build-142)',
      sourceBranch: 'feature/GAME-142-vulkan-water-fix',
    });
  }

  try {
    const res = await api
      .asApp()
      .requestBitbucket(
        route`/2.0/repositories/${workspaceUuid}/${repoUuid}/pullrequests/${String(prId)}`
      );
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        source?: {
          branch?: { name?: string };
          commit?: { hash?: string };
        };
      };
      return extractIssueAndBuildFromPr({
        title: data.title,
        sourceBranch: data.source?.branch?.name,
        commitHash: data.source?.commit?.hash,
      });
    }
  } catch (err) {
    console.warn('[FrameGate Bitbucket] Fallback PR metadata:', err);
  }

  return extractIssueAndBuildFromPr({
    title: `PR #${prId} (GAME-142)`,
    sourceBranch: 'feature/GAME-142-gpu-verify',
  });
}

async function resolveGpuStatusForPr(prCtx: PrContextSummary): Promise<RemoteGpuStatus> {
  const [bridgeUrl, bridgeSecret] = await Promise.all([
    kvs.get<string>(BRIDGE_URL_KEY),
    kvs.getSecret<string>(BRIDGE_SECRET_KEY),
  ]);

  if (bridgeUrl && bridgeSecret) {
    const sep = bridgeUrl.includes('?') ? '&' : '?';
    const targetUrl = `${bridgeUrl}${sep}issueKey=${encodeURIComponent(prCtx.issueKey)}`;
    const sig = signBridgeMessage(`GET:${prCtx.issueKey}`, bridgeSecret);
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Framegate-Signature': sig,
      },
    });
    if (res.ok) {
      return (await res.json()) as RemoteGpuStatus;
    }
  }

  const cached = await kvs.get<RemoteGpuStatus>(`${SANDBOX_CACHE_PREFIX}${prCtx.issueKey}`);
  return cached || buildSandboxPrStatus(prCtx);
}

/**
 * Bitbucket Custom Merge Check (`bitbucket:mergeCheck`)
 * Blocks merging a Pull Request if the Agentic GPU check failed Confluence SLA or compute gates.
 */
export async function mergeCheckHandler(event: BitbucketMergeEvent) {
  const prCtx = await fetchPrMetadata(
    event.workspace?.uuid,
    event.repository?.uuid,
    event.pullrequest?.id
  );
  const gpuStatus = await resolveGpuStatusForPr(prCtx);
  return evaluateBitbucketMergeCheck(prCtx, gpuStatus);
}

resolver.define('getPrGpuCard', async ({ context }) => {
  const ext = (
    context as {
      extension?: {
        workspace?: { uuid?: string };
        repository?: { uuid?: string };
        pullRequest?: { id?: number | string };
      };
    }
  )?.extension;

  const prCtx = await fetchPrMetadata(
    ext?.workspace?.uuid,
    ext?.repository?.uuid,
    ext?.pullRequest?.id
  );
  const [gpuStatus, bridgeUrl] = await Promise.all([
    resolveGpuStatusForPr(prCtx),
    kvs.get<string>(BRIDGE_URL_KEY),
  ]);
  const mergeVerdict = evaluateBitbucketMergeCheck(prCtx, gpuStatus);

  return {
    prCtx,
    gpuStatus,
    mergeVerdict,
    isBridgeConfigured: Boolean(bridgeUrl),
  };
});

resolver.define('triggerPrIntentRun', async ({ payload, context }) => {
  const p = (payload || {}) as { intent?: string; buildIdOverride?: string };
  const ext = (
    context as {
      extension?: {
        workspace?: { uuid?: string };
        repository?: { uuid?: string };
        pullRequest?: { id?: number | string };
      };
    }
  )?.extension;

  const prCtx = await fetchPrMetadata(
    ext?.workspace?.uuid,
    ext?.repository?.uuid,
    ext?.pullRequest?.id
  );
  if (p.buildIdOverride) {
    prCtx.buildId = p.buildIdOverride;
  }

  const [bridgeUrl, bridgeSecret] = await Promise.all([
    kvs.get<string>(BRIDGE_URL_KEY),
    kvs.getSecret<string>(BRIDGE_SECRET_KEY),
  ]);

  if (bridgeUrl && bridgeSecret) {
    const rawBody = JSON.stringify({
      action: 'trigger',
      issueKey: prCtx.issueKey,
      buildId: prCtx.buildId,
      intent: p.intent,
    });
    const sig = signBridgeMessage(rawBody, bridgeSecret);
    await fetch(bridgeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Framegate-Signature': sig,
      },
      body: rawBody,
    });
    const gpuStatus = await resolveGpuStatusForPr(prCtx);
    return {
      prCtx,
      gpuStatus,
      mergeVerdict: evaluateBitbucketMergeCheck(prCtx, gpuStatus),
    };
  }

  const nextSandbox = buildSandboxPrStatus(prCtx, p.intent);
  await kvs.set(`${SANDBOX_CACHE_PREFIX}${prCtx.issueKey}`, nextSandbox);
  return {
    prCtx,
    gpuStatus: nextSandbox,
    mergeVerdict: evaluateBitbucketMergeCheck(prCtx, nextSandbox),
  };
});

resolver.define('getBridgeSettings', async () => {
  const [bridgeUrl, bridgeSecret] = await Promise.all([
    kvs.get<string>(BRIDGE_URL_KEY),
    kvs.getSecret<string>(BRIDGE_SECRET_KEY),
  ]);
  return {
    bridgeUrl: bridgeUrl || '',
    hasSecret: Boolean(bridgeSecret && bridgeSecret.length >= 16),
  };
});

resolver.define('saveBridgeSettings', async ({ payload }) => {
  const { bridgeUrl, bridgeSecret } = (payload || {}) as {
    bridgeUrl?: string;
    bridgeSecret?: string;
  };
  await kvs.set(BRIDGE_URL_KEY, (bridgeUrl || '').trim());
  if (bridgeSecret && bridgeSecret.trim().length > 0) {
    await kvs.setSecret(BRIDGE_SECRET_KEY, bridgeSecret.trim());
  }
  return { ok: true };
});

export const uiHandler = resolver.getDefinitions();
