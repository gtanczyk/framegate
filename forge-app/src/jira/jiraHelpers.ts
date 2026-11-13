import api, { route } from '@forge/api';
import { randomBytes } from 'node:crypto';
import { GeneratedArtifact, GpuBenchmarkRun, PlaytestBugInput } from '../types';

export function buildMultipartAttachmentBody(
  filename: string,
  mimeType: string,
  fileBytes: Buffer,
  boundary = `----FrameGateBoundary${randomBytes(12).toString('hex')}`
): { body: Buffer; contentType: string; boundary: string } {
  const safeFilename = filename.replace(/["\r\n]/g, '_');
  const safeMime = mimeType.replace(/[\r\n]/g, '') || 'application/octet-stream';

  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
      `Content-Type: ${safeMime}\r\n\r\n`,
    'utf8'
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');

  return {
    body: Buffer.concat([header, fileBytes, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`,
    boundary,
  };
}

interface JiraCreatedAttachment {
  id: string;
  filename: string;
  size: number;
  mimeType?: string;
  content?: string;
  thumbnail?: string;
}

/**
 * Uploads binary artifacts (PNG screenshots, WebM video clips, JSON compute reports)
 * to a Jira issue via /rest/api/3/issue/{issueKey}/attachments and strips base64Data
 * so @forge/kvs only stores lightweight attachment metadata & links.
 */
export async function uploadArtifactsToJiraIssue(
  issueKey: string,
  artifacts: GeneratedArtifact[]
): Promise<GeneratedArtifact[]> {
  const sanitized: GeneratedArtifact[] = [];

  for (const artifact of artifacts) {
    const { base64Data, ...rest } = artifact;
    if (!base64Data || base64Data.length === 0) {
      sanitized.push(rest);
      continue;
    }

    let fileBytes: Buffer;
    try {
      fileBytes = Buffer.from(base64Data, 'base64');
    } catch {
      sanitized.push(rest);
      continue;
    }

    const ext =
      rest.mimeType === 'video/webm'
        ? 'webm'
        : rest.mimeType === 'video/mp4'
          ? 'mp4'
          : rest.mimeType === 'image/jpeg'
            ? 'jpg'
            : rest.mimeType === 'text/plain'
              ? 'log'
              : rest.mimeType === 'image/png'
          ? 'png'
          : rest.mimeType === 'application/json'
            ? 'json'
            : 'bin';
    const filename =
      rest.filename ||
      `framegate-${rest.kind}-${Date.now().toString(36)}.${ext}`;

    try {
      const { body, contentType } = buildMultipartAttachmentBody(
        filename,
        rest.mimeType,
        fileBytes
      );

      // Convert Buffer to exact ArrayBuffer slice for Forge requestJira compatibility
      const arrayBufferBody = body.buffer.slice(
        body.byteOffset,
        body.byteOffset + body.byteLength
      ) as ArrayBuffer;

      const res = await api
        .asApp()
        .requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'X-Atlassian-Token': 'no-check',
            'Content-Type': contentType,
          },
          body: arrayBufferBody,
        });

      if (res.ok) {
        const createdList = (await res.json()) as JiraCreatedAttachment[];
        const created = Array.isArray(createdList) ? createdList[0] : undefined;
        if (created?.id) {
          sanitized.push({
            ...rest,
            filename: created.filename || filename,
            jiraAttachmentId: String(created.id),
            downloadUrl:
              created.content || `/rest/api/3/attachment/content/${created.id}`,
            thumbnailUrl: created.thumbnail,
            sizeBytes: created.size ?? fileBytes.byteLength,
          });
          continue;
        }
      } else {
        const errText = await res.text();
        console.warn(
          `[FrameGate] Jira attachment upload returned ${res.status} on ${issueKey}: ${errText.slice(0, 200)}`
        );
      }
    } catch (err) {
      console.warn(`[FrameGate] Could not upload attachment ${filename} to ${issueKey}:`, err);
    }

    sanitized.push({
      ...rest,
      filename,
      sizeBytes: fileBytes.byteLength,
    });
  }

  return sanitized;
}

/**
 * Reads an attachment's bytes as a data: URL so the Custom UI can render real evidence
 * (the browser cannot load Jira attachment URLs from inside the Forge iframe).
 */
export async function readAttachmentAsDataUrl(
  attachmentId: string,
  mimeType: string,
  maxBytes = 1_500_000
): Promise<string | null> {
  try {
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/attachment/content/${attachmentId}?redirect=false`, {
        headers: { Accept: '*/*' },
      });
    if (!res.ok) {
      console.warn(`[FrameGate] Attachment ${attachmentId} content returned ${res.status}`);
      return null;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
    return `data:${mimeType};base64,${bytes.toString('base64')}`;
  } catch (err) {
    console.warn(`[FrameGate] Could not read attachment ${attachmentId}:`, err);
    return null;
  }
}

/**
 * Posts a structured Atlassian Document Format (ADF) comment on a Jira issue with polymorphic GPU verification evidence.
 */
export async function postBenchmarkCommentToJira(issueKey: string, run: GpuBenchmarkRun): Promise<void> {
  const badge = run.status === 'SHIP' ? '[SHIP]' : '[BLOCKED]';
  const workload = run.plan?.workloadKind || '3d-scene-benchmark';
  const attachedFiles = (run.artifacts || [])
    .filter((a) => a.jiraAttachmentId && a.filename)
    .map((a) => `${a.filename} (${Math.max(1, Math.round((a.sizeBytes || 1024) / 1024))} KB)`);

  const bulletLines: string[] = [
    `Intent: ${run.intent || 'Automated Cloud GPU verification'}`,
    `Workload / Ref: ${run.sceneName} (${run.buildId}) | Hardware: ${run.gpuModel}`,
  ];

  if (workload === 'cuda-compute' && run.computeResults) {
    bulletLines.push(
      `CUDA Telemetry: throughput ${run.computeResults.throughput || 'n/a'} | p99 decode latency ${run.computeResults.p99LatencyMs ?? 'n/a'} ms | Tensor Core ${run.computeResults.fp16Tflops ?? 'n/a'} TFLOPS`
    );
    bulletLines.push(
      `Peak Allocated VRAM: ${run.peakVramGb.toFixed(1)} GB | Exit Code: ${run.computeResults.exitCode ?? run.shaderErrors}`
    );
  } else {
    const diffSegment =
      typeof run.visualDiffPct === 'number'
        ? ` | Render diff vs ${run.baseline?.ref || 'baseline'}: ${run.visualDiffPct}% px${run.renderDiff ? ` (SSIM ${run.renderDiff.ssim})` : ''}`
        : '';
    bulletLines.push(
      `Frame Telemetry: Avg ${run.avgFps.toFixed(1)} FPS | 1% Low ${run.onePercentLowFps.toFixed(1)} FPS${diffSegment}`
    );
    bulletLines.push(
      `Peak GPU Memory: ${run.peakVramGb.toFixed(1)} GB | Shader / Validation Errors: ${run.shaderErrors}`
    );
  }

  bulletLines.push(
    `Execution & FinOps: ${run.durationSec}s wall time | $${run.estimatedCostUsd.toFixed(3)} Spot GPU cost | Instance terminated: ${run.vmTerminated ? 'YES' : 'IN PROGRESS'}`
  );

  if (attachedFiles.length > 0) {
    bulletLines.push(`Attached Jira Evidence: ${attachedFiles.join(', ')}`);
  }

  const body = {
    body: {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [
            {
              type: 'text',
              text: `${badge} FrameGate GPU Verification — ${run.buildId}`,
            },
          ],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: run.summary }],
        },
        {
          type: 'bulletList',
          content: bulletLines.map((line) => ({
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: line }] }],
          })),
        },
      ],
    },
  };

  try {
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.warn(`[FrameGate] Could not post Jira comment on ${issueKey}:`, err);
  }
}

/**
 * Creates a Sub-task (or linked Bug/Task fallback) in Jira when filing a defect from GPU verification evidence.
 */
export async function createPlaytestBugInJira(
  input: PlaytestBugInput
): Promise<{ createdKey: string; summary: string }> {
  const issueRes = await api.asApp().requestJira(
    route`/rest/api/3/issue/${input.issueKey}?fields=project,issuetype`,
    { headers: { Accept: 'application/json' } }
  );

  if (!issueRes.ok) {
    throw new Error(`Unable to read parent Jira issue ${input.issueKey} (${issueRes.status}).`);
  }

  const parentIssue = (await issueRes.json()) as {
    id: string;
    fields: { project: { id: string; key: string } };
  };
  const projectId = parentIssue.fields.project.id;

  // Discover available issue types in the target project
  const metaRes = await api.asApp().requestJira(
    route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`,
    { headers: { Accept: 'application/json' } }
  );

  let subtaskTypeId: string | undefined;
  let fallbackTypeId: string | undefined;

  if (metaRes.ok) {
    const meta = (await metaRes.json()) as {
      issueTypes?: Array<{ id: string; subtask?: boolean; name?: string }>;
      values?: Array<{ id: string; subtask?: boolean; name?: string }>;
    };
    const types = meta.issueTypes || meta.values || [];
    subtaskTypeId = types.find((t) => t.subtask)?.id;
    fallbackTypeId =
      types.find((t) => /bug|defect/i.test(t.name || ''))?.id ||
      types.find((t) => !t.subtask)?.id;
  }

  const metricLabel = input.observedFps > 0 ? ` (${input.observedFps} FPS)` : '';
  const summary = `[FrameGate ${input.buildId}] ${input.note} @ ${input.coordinates}${metricLabel}`.slice(
    0,
    240
  );
  const adfDescription = {
    version: 1,
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `Defect captured from FrameGate Cloud GPU verification evidence for parent issue ${input.issueKey}.`,
          },
        ],
      },
      {
        type: 'bulletList',
        content: [
          `Source Ref / Build: ${input.buildId}`,
          `Workload / Scene: ${input.sceneName}`,
          `Timecode / Coordinates: ${input.coordinates}`,
          `Observed Telemetry: ${input.observedFps > 0 ? `${input.observedFps} FPS` : 'See parent GPU run evidence'}`,
          `Engineering Note: ${input.note}`,
        ].map((item) => ({
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: item }] }],
        })),
      },
    ],
  };

  const fields: Record<string, unknown> = {
    project: { id: projectId },
    summary,
    description: adfDescription,
  };

  if (subtaskTypeId) {
    fields.issuetype = { id: subtaskTypeId };
    fields.parent = { key: input.issueKey };
  } else if (fallbackTypeId) {
    fields.issuetype = { id: fallbackTypeId };
  } else {
    throw new Error('No creatable Jira issue types found in target project.');
  }

  const createRes = await api.asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });

  if (!createRes.ok) {
    const errBody = await createRes.text();
    throw new Error(`Failed to create Jira defect issue (${createRes.status}): ${errBody}`);
  }

  const created = (await createRes.json()) as { key: string };
  return { createdKey: created.key, summary };
}
