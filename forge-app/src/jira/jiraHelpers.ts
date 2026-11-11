import api, { route } from '@forge/api';
import { GpuBenchmarkRun, PlaytestBugInput } from '../types';

/**
 * Posts a structured Atlassian Document Format (ADF) comment on a Jira issue with GPU benchmark telemetry.
 */
export async function postBenchmarkCommentToJira(issueKey: string, run: GpuBenchmarkRun): Promise<void> {
  const badge = run.status === 'SHIP' ? '✅ SHIP WITH CONFIDENCE' : '🛑 BLOCK RELEASE';
  const body = {
    body: {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: `${badge} — FrameGate GPU Report (${run.buildId})` }],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: run.summary }],
        },
        {
          type: 'bulletList',
          content: [
            `Scena: ${run.sceneName} | GPU: ${run.gpuModel}`,
            `Średnie FPS: ${run.avgFps.toFixed(1)} FPS | 1% Low: ${run.onePercentLowFps.toFixed(1)} FPS`,
            `Szczytowe VRAM: ${run.peakVramGb.toFixed(1)} GB | Błędy shaderów: ${run.shaderErrors}`,
            `Czas trwania: ${run.durationSec}s | Koszt chmury: $${run.estimatedCostUsd.toFixed(3)} (VM wyłączona: ${run.vmTerminated ? 'TAK' : 'W TRAKCIE'})`,
          ].map((line) => ({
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
 * Creates a Sub-task (or linked Task fallback) in Jira when capturing a bug from a Cloud GPU playtest session.
 */
export async function createPlaytestBugInJira(
  input: PlaytestBugInput
): Promise<{ createdKey: string; summary: string }> {
  const issueRes = await api.asApp().requestJira(
    route`/rest/api/3/issue/${input.issueKey}?fields=project,issuetype`,
    { headers: { Accept: 'application/json' } }
  );

  if (!issueRes.ok) {
    throw new Error(`Nie można odczytać zgłoszenia nadrzędnego ${input.issueKey} (${issueRes.status}).`);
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
      types.find((t) => /bug|błąd/i.test(t.name || ''))?.id || types.find((t) => !t.subtask)?.id;
  }

  const summary = `[GPU Playtest ${input.buildId}] ${input.note} @ ${input.coordinates} (${input.observedFps} FPS)`;
  const adfDescription = {
    version: 1,
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `Zgłoszenie przechwycone automatycznie podczas sesji FrameGate Cloud GPU Playtest dla zadania ${input.issueKey}.`,
          },
        ],
      },
      {
        type: 'bulletList',
        content: [
          `Build: ${input.buildId}`,
          `Scena / Mapa: ${input.sceneName}`,
          `Pozycja kamery: ${input.coordinates}`,
          `Zmierzone FPS w chwili zrzutu: ${input.observedFps} FPS`,
          `Notatka testera: ${input.note}`,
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
    throw new Error('Brak dostępnych typów zgłoszeń w projekcie Jiry.');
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
    throw new Error(`Nie udało się utworzyć zgłoszenia w Jirze (${createRes.status}): ${errBody}`);
  }

  const created = (await createRes.json()) as { key: string };
  return { createdKey: created.key, summary };
}
