import api, { route } from '@forge/api';
import { PerformanceSla } from '../types';

export const DEFAULT_SLA: PerformanceSla = {
  sourceTitle: 'Domyślny profil: Performance Budget Q4 (1080p)',
  targetGpu: 'NVIDIA L4 / RTX 3060',
  resolution: '1920x1080',
  minAvgFps: 60,
  minOnePercentLowFps: 45,
  maxVramGb: 6.0,
};

/**
 * Extracts numeric FPS / 1% Low / VRAM SLA thresholds from Confluence storage HTML or plain text.
 */
export function parseSlaFromContent(rawContent: string, title?: string, url?: string): PerformanceSla {
  const plain = rawContent
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ge;|≥/g, '>=')
    .replace(/&le;|≤/g, '<=')
    .replace(/\s+/g, ' ')
    .trim();

  const avgMatch =
    plain.match(/(?:avg|average|średnie|min\.?\s*średnie|target)\s*fps[^0-9]{0,20}(\d+(?:\.\d+)?)/i) ||
    plain.match(/(?:>=|min\.?)\s*(\d+(?:\.\d+)?)\s*fps/i);

  const lowMatch =
    plain.match(/1%\s*low(?:\s*fps)?[^0-9]{0,20}(\d+(?:\.\d+)?)/i);

  const vramMatch =
    plain.match(/(?:vram|pamięć\s*gpu|memory\s*budget)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*gb/i) ||
    plain.match(/(?:<=|max\.?)\s*(\d+(?:\.\d+)?)\s*gb\s*vram/i);

  const resMatch = plain.match(/\b(1920x1080|2560x1440|3840x2160|1080p|1440p|4k)\b/i);

  return {
    sourceTitle: title || DEFAULT_SLA.sourceTitle,
    sourceUrl: url,
    targetGpu: DEFAULT_SLA.targetGpu,
    resolution: resMatch ? resMatch[1] : DEFAULT_SLA.resolution,
    minAvgFps: avgMatch ? Number(avgMatch[1]) : DEFAULT_SLA.minAvgFps,
    minOnePercentLowFps: lowMatch ? Number(lowMatch[1]) : DEFAULT_SLA.minOnePercentLowFps,
    maxVramGb: vramMatch ? Number(vramMatch[1]) : DEFAULT_SLA.maxVramGb,
  };
}

/**
 * Looks up remote links on a Jira issue to find any linked Confluence SLA / Performance Budget page,
 * falling back cleanly to issue description overrides or DEFAULT_SLA.
 */
export async function resolveIssuePerformanceSla(issueKey: string): Promise<{
  sla: PerformanceSla;
  sceneName: string;
  issueSummary: string;
}> {
  let issueSummary = issueKey;
  let sceneName = 'Mroczne Bagna (Level_Swamp_03)';
  let descriptionText = '';

  try {
    const issueRes = await api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,description`,
      { headers: { Accept: 'application/json' } }
    );
    if (issueRes.ok) {
      const issueData = (await issueRes.json()) as {
        fields?: { summary?: string; description?: unknown };
      };
      if (issueData.fields?.summary) {
        issueSummary = issueData.fields.summary;
        const mapBracket = issueSummary.match(/\[(?:Mapa|Map|Scene|Scena):\s*([^\]]+)\]/i);
        if (mapBracket?.[1]) {
          sceneName = mapBracket[1].trim();
        }
      }
      if (issueData.fields?.description) {
        descriptionText = JSON.stringify(issueData.fields.description);
      }
    }

    const linksRes = await api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/remotelink`,
      { headers: { Accept: 'application/json' } }
    );

    if (linksRes.ok) {
      const links = (await linksRes.json()) as Array<{
        object?: { url?: string; title?: string };
      }>;
      const confluenceLink = links.find((l) => l.object?.url?.includes('/wiki/'));
      const pageIdMatch = confluenceLink?.object?.url?.match(/\/pages\/(\d+)/);

      if (pageIdMatch?.[1]) {
        const pageId = pageIdMatch[1];
        const pageRes = await api.asApp().requestConfluence(
          route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
          { headers: { Accept: 'application/json' } }
        );
        if (pageRes.ok) {
          const pageData = (await pageRes.json()) as {
            title?: string;
            body?: { storage?: { value?: string } };
          };
          const storageHtml = pageData.body?.storage?.value || '';
          return {
            sla: parseSlaFromContent(
              storageHtml,
              pageData.title || confluenceLink?.object?.title,
              confluenceLink?.object?.url
            ),
            sceneName,
            issueSummary,
          };
        }
      }
    }
  } catch (err) {
    console.warn(`[FrameGate] Falling back to default SLA for ${issueKey}:`, err);
  }

  if (descriptionText) {
    const parsedFromDesc = parseSlaFromContent(descriptionText, `Opis zgłoszenia ${issueKey}`);
    const hasCustom =
      parsedFromDesc.minAvgFps !== DEFAULT_SLA.minAvgFps ||
      parsedFromDesc.maxVramGb !== DEFAULT_SLA.maxVramGb;
    if (hasCustom) {
      return { sla: parsedFromDesc, sceneName, issueSummary };
    }
  }

  return { sla: DEFAULT_SLA, sceneName, issueSummary };
}

/**
 * Reads the current Confluence page (when invoked from the FrameGate Confluence Macro)
 * to extract live SLA thresholds and any referenced Jira issue key (e.g. GAME-142).
 */
export async function resolveConfluencePageSlaAndIssue(pageId?: string): Promise<{
  pageTitle: string;
  sla: PerformanceSla;
  detectedIssueKey: string;
}> {
  if (!pageId) {
    return {
      pageTitle: DEFAULT_SLA.sourceTitle,
      sla: DEFAULT_SLA,
      detectedIssueKey: 'GAME-142',
    };
  }

  try {
    const pageRes = await api.asApp().requestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
      { headers: { Accept: 'application/json' } }
    );
    if (pageRes.ok) {
      const pageData = (await pageRes.json()) as {
        title?: string;
        body?: { storage?: { value?: string } };
      };
      const storageHtml = pageData.body?.storage?.value || '';
      const pageTitle = pageData.title || `Strona Confluence #${pageId}`;
      const sla = parseSlaFromContent(storageHtml, pageTitle);
      const plain = storageHtml.replace(/<[^>]+>/g, ' ');
      const issueMatch = plain.match(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/);
      return {
        pageTitle,
        sla,
        detectedIssueKey: issueMatch?.[1] || 'GAME-142',
      };
    }
  } catch (err) {
    console.warn(`[FrameGate] Failed to read Confluence page ${pageId}:`, err);
  }

  return {
    pageTitle: DEFAULT_SLA.sourceTitle,
    sla: DEFAULT_SLA,
    detectedIssueKey: 'GAME-142',
  };
}
