import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSandboxPrStatus,
  evaluateBitbucketMergeCheck,
  extractIssueAndBuildFromPr,
  signBridgeMessage,
} from '../src/prLogic';

describe('FrameGate Bitbucket PR Context & Merge Check Gate', () => {
  it('extracts Jira issue key and build/branch identifier from PR branch and title', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: '[ENG-142] Fix PBR water reflection shader in build-142',
      sourceBranch: 'fix/ENG-142-water-ssr',
    });
    assert.equal(ctx.issueKey, 'ENG-142');
    assert.equal(ctx.buildId, 'build-142');
  });

  it('blocks Bitbucket PR merge when GPU run violates Confluence SLA (build-141)', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: 'WIP water specular shader (build-141)',
      sourceBranch: 'fix/ENG-142-broken-shader',
    });
    const status = buildSandboxPrStatus(
      ctx,
      'Compare this branch on Spot GPU, record video, and block merge on FPS drop'
    );
    const verdict = evaluateBitbucketMergeCheck(ctx, status);
    assert.equal(verdict.success, false);
    assert.match(verdict.message, /MERGE BLOCKED/);
  });

  it('allows Bitbucket PR merge when polymorphic CUDA or render run passes SLA', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: '[ENG-142] Optimize AWQ kernel latency',
      sourceBranch: 'feat/ENG-142-awq-kernel',
    });
    const status = buildSandboxPrStatus(
      ctx,
      'Benchmark CUDA FP16 decode latency and TFLOPS on Spot L4'
    );
    const verdict = evaluateBitbucketMergeCheck(ctx, status);
    assert.equal(verdict.success, true);
    assert.match(verdict.message, /PASSED/);
    assert.match(verdict.message, /p99/);
  });

  it('generates deterministic HMAC-SHA256 bridge signatures', () => {
    const sig = signBridgeMessage('GET:ENG-142', 'secret-123');
    assert.equal(sig.length, 64);
  });
});
