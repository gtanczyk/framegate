import { parse as parseYaml } from 'yaml';
import { BenchmarkParams, PerformanceSla } from '../types';

/** SLA thresholds a repository may set in the `sla:` section of `.framegate.yml`. */
export interface SlaOverrides {
  minAvgFps?: number;
  minOnePercentLowFps?: number;
  maxVramGb?: number;
  maxVisualDiffPct?: number;
  maxP99LatencyMs?: number;
}

export interface FramegatePolicy {
  version: number;
  sla: SlaOverrides;
  benchmark: BenchmarkParams & { project?: string; captureFrames?: number[]; pixelThreshold?: number };
  /** Human-readable problems found while validating; invalid values are dropped, not guessed. */
  warnings: string[];
}

const SLA_LIMITS: Record<keyof SlaOverrides, [number, number]> = {
  minAvgFps: [1, 1000],
  minOnePercentLowFps: [1, 1000],
  maxVramGb: [0.1, 512],
  maxVisualDiffPct: [0, 100],
  maxP99LatencyMs: [0.01, 600000],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberInRange(value: unknown, lo: number, hi: number): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
}

/** Validates an already-parsed `sla` mapping (also used for the runner's pre-parsed copy). */
export function validateSlaOverrides(raw: unknown, warnings: string[] = []): SlaOverrides {
  const out: SlaOverrides = {};
  if (raw === undefined || raw === null) return out;
  if (!isRecord(raw)) {
    warnings.push('sla: must be a mapping of threshold names to numbers.');
    return out;
  }
  for (const key of Object.keys(raw)) {
    if (!(key in SLA_LIMITS)) {
      warnings.push(`sla.${key}: unknown threshold (supported: ${Object.keys(SLA_LIMITS).join(', ')}).`);
      continue;
    }
    const typedKey = key as keyof SlaOverrides;
    const [lo, hi] = SLA_LIMITS[typedKey];
    const n = numberInRange(raw[key], lo, hi);
    if (n === undefined) {
      warnings.push(`sla.${key}: expected a number in [${lo}, ${hi}], got ${JSON.stringify(raw[key])}.`);
      continue;
    }
    out[typedKey] = n;
  }
  return out;
}

/**
 * Parses the text of a repository's `.framegate.yml`.
 * Throws on YAML syntax errors; invalid individual values are reported in `warnings` and ignored.
 */
export function parseFramegatePolicy(yamlText: string): FramegatePolicy {
  let doc: unknown;
  try {
    doc = parseYaml(yamlText);
  } catch (err) {
    throw new Error(`.framegate.yml is not valid YAML: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
  }
  if (doc === null || doc === undefined) {
    return { version: 1, sla: {}, benchmark: {}, warnings: [] };
  }
  if (!isRecord(doc)) {
    throw new Error('.framegate.yml must be a YAML mapping at the top level.');
  }

  const warnings: string[] = [];
  const version = numberInRange(doc.version, 1, 1) ?? 1;
  if (doc.version !== undefined && doc.version !== 1) {
    warnings.push(`version: only version 1 is supported, got ${JSON.stringify(doc.version)}.`);
  }
  const sla = validateSlaOverrides(doc.sla, warnings);

  const benchmark: FramegatePolicy['benchmark'] = {};
  if (doc.benchmark !== undefined) {
    if (!isRecord(doc.benchmark)) {
      warnings.push('benchmark: must be a mapping.');
    } else {
      const b = doc.benchmark;
      if (typeof b.project === 'string' && !b.project.includes('..')) benchmark.project = b.project;
      if (typeof b.scene === 'string' && b.scene.startsWith('res://')) benchmark.scene = b.scene;
      else if (b.scene !== undefined) warnings.push('benchmark.scene: expected a res:// path.');
      if (typeof b.resolution === 'string' && /^\d{3,5}x\d{3,5}$/.test(b.resolution)) {
        benchmark.resolution = b.resolution;
      } else if (b.resolution !== undefined) warnings.push('benchmark.resolution: expected WIDTHxHEIGHT.');
      if (typeof b.baselineRef === 'string' && /^[\w./-]{1,120}$/.test(b.baselineRef)) {
        benchmark.baselineRef = b.baselineRef;
      } else if (b.baselineRef !== undefined) warnings.push('benchmark.baselineRef: expected a git ref.');
      const ints: Array<['frames' | 'warmupFrames' | 'videoSeconds' | 'pixelThreshold', number, number]> = [
        ['frames', 10, 20000],
        ['warmupFrames', 0, 5000],
        ['videoSeconds', 1, 30],
        ['pixelThreshold', 0, 255],
      ];
      for (const [key, lo, hi] of ints) {
        if (b[key] === undefined) continue;
        const n = numberInRange(b[key], lo, hi);
        if (n === undefined) warnings.push(`benchmark.${key}: expected an integer in [${lo}, ${hi}].`);
        else benchmark[key] = Math.round(n);
      }
      if (Array.isArray(b.captureFrames)) {
        benchmark.captureFrames = b.captureFrames
          .map((f) => numberInRange(f, 0, 25000))
          .filter((f): f is number => f !== undefined)
          .map(Math.round)
          .slice(0, 4);
      }
    }
  }

  return { version, sla, benchmark, warnings };
}

/**
 * Applies repository thresholds on top of the Confluence / default SLA.
 * The repository file is the most specific source, so its values win key by key.
 */
export function applySlaOverrides(base: PerformanceSla, overrides: SlaOverrides): PerformanceSla {
  const keys = (Object.keys(overrides) as Array<keyof SlaOverrides>).filter(
    (k) => typeof overrides[k] === 'number'
  );
  if (keys.length === 0) return base;
  const merged: PerformanceSla = { ...base };
  for (const key of keys) {
    merged[key] = overrides[key] as number;
  }
  merged.overriddenByRepoPolicy = keys;
  merged.sourceTitle = `${base.sourceTitle} + .framegate.yml`;
  return merged;
}

/** Resolves the SLA for a run from the runner's `repoPolicy` callback field. */
export function resolveEffectiveSla(
  base: PerformanceSla,
  repoPolicy: { raw?: string; sla?: unknown } | null | undefined
): { sla: PerformanceSla; warnings: string[] } {
  if (!repoPolicy) return { sla: base, warnings: [] };
  if (typeof repoPolicy.raw === 'string' && repoPolicy.raw.trim() !== '') {
    try {
      const policy = parseFramegatePolicy(repoPolicy.raw);
      return { sla: applySlaOverrides(base, policy.sla), warnings: policy.warnings };
    } catch (err) {
      return { sla: base, warnings: [err instanceof Error ? err.message : String(err)] };
    }
  }
  const warnings: string[] = [];
  return { sla: applySlaOverrides(base, validateSlaOverrides(repoPolicy.sla, warnings)), warnings };
}
