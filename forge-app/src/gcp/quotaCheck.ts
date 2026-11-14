interface QuotaEntry {
  metric?: string;
  limit?: number;
  usage?: number;
}

export interface QuotaCheckResult {
  ok: boolean;
  message: string;
}

/** Regional Spot quota metrics that can cover one GPU of the given type. */
export function spotGpuQuotaMetrics(gpuType: string): string[] {
  if (gpuType === 'nvidia-tesla-t4') return ['PREEMPTIBLE_NVIDIA_T4_GPUS', 'NVIDIA_T4_GPUS'];
  if (gpuType === 'nvidia-l4') return ['PREEMPTIBLE_NVIDIA_L4_GPUS', 'NVIDIA_L4_GPUS'];
  return [];
}

function headroom(entry: QuotaEntry | undefined): number | undefined {
  if (!entry || typeof entry.limit !== 'number') return undefined;
  return entry.limit - (entry.usage ?? 0);
}

/**
 * Pure decision over the project and region quota lists: a Spot GPU VM needs one free
 * GPUS_ALL_REGIONS slot and one free regional slot for its GPU type. New projects start
 * with GPUS_ALL_REGIONS = 0, and GCP then rejects the VM asynchronously.
 */
export function evaluateGpuQuota(params: {
  gpuType: string;
  region: string;
  projectQuotas: QuotaEntry[];
  regionQuotas: QuotaEntry[];
}): QuotaCheckResult {
  const global = params.projectQuotas.find((q) => q.metric === 'GPUS_ALL_REGIONS');
  const globalFree = headroom(global);
  if (globalFree !== undefined && globalFree < 1) {
    return {
      ok: false,
      message: `IAM works, but GPU quota GPUS_ALL_REGIONS is ${global?.limit ?? 0} (used ${global?.usage ?? 0}) on this project, so GCP will reject every GPU VM. Request an increase in IAM & Admin -> Quotas, or use the CPU tier (software Vulkan) meanwhile.`,
    };
  }

  const candidates = spotGpuQuotaMetrics(params.gpuType);
  const regional = candidates
    .map((metric) => params.regionQuotas.find((q) => q.metric === metric))
    .find((q) => q !== undefined);
  const regionalFree = headroom(regional);
  if (regional && regionalFree !== undefined && regionalFree < 1) {
    return {
      ok: false,
      message: `IAM works, but quota ${regional.metric} in ${params.region} is ${regional.limit} (used ${regional.usage ?? 0}). Pick another zone or GPU tier, or request an increase.`,
    };
  }

  const parts = [
    globalFree !== undefined ? `GPUS_ALL_REGIONS free: ${globalFree}` : undefined,
    regional && regionalFree !== undefined
      ? `${regional.metric} free in ${params.region}: ${regionalFree}`
      : undefined,
  ].filter(Boolean);
  return {
    ok: true,
    message: parts.length > 0 ? `Quota OK (${parts.join(', ')}).` : 'Quota could not be read; launch may still fail.',
  };
}

/** Reads project and region quotas with the service account token and evaluates them. */
export async function checkGpuQuota(params: {
  token: string;
  projectId: string;
  zone: string;
  gpuType: string;
}): Promise<QuotaCheckResult> {
  const region = params.zone.replace(/-[a-z]$/, '');
  const base = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(params.projectId)}`;
  const headers = { Authorization: `Bearer ${params.token}` };
  try {
    const [projectRes, regionRes] = await Promise.all([
      fetch(`${base}?fields=quotas`, { headers }),
      fetch(`${base}/regions/${encodeURIComponent(region)}?fields=quotas`, { headers }),
    ]);
    const projectQuotas = projectRes.ok
      ? (((await projectRes.json()) as { quotas?: QuotaEntry[] }).quotas ?? [])
      : [];
    const regionQuotas = regionRes.ok
      ? (((await regionRes.json()) as { quotas?: QuotaEntry[] }).quotas ?? [])
      : [];
    return evaluateGpuQuota({ gpuType: params.gpuType, region, projectQuotas, regionQuotas });
  } catch (err) {
    return {
      ok: true,
      message: `Quota could not be read (${err instanceof Error ? err.message : 'unknown error'}); launch may still fail.`,
    };
  }
}
