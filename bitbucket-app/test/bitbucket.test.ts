import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSandboxPrStatus,
  evaluateBitbucketMergeCheck,
  extractIssueAndBuildFromPr,
  signBridgeMessage,
} from '../src/prLogic';

describe('FrameGate Bitbucket PR Context & Merge Check Gate', () => {
  it('extracts Jira issue key and build identifier from PR branch and title', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: '[GAME-142] Fix swamp reflection shader in build-142',
      sourceBranch: 'feature/GAME-142-vulkan-fix',
    });
    assert.equal(ctx.issueKey, 'GAME-142');
    assert.equal(ctx.buildId, 'build-142');
  });

  it('blocks Bitbucket PR merge when GPU run violates Confluence SLA (build-141)', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: 'WIP volumetric fog shader (build-141)',
      sourceBranch: 'feature/GAME-142-broken-fog',
    });
    const status = buildSandboxPrStatus(
      ctx,
      'Sprawdź tę gałąź na GPU, nagraj wideo i zablokuj Merge przy spadku FPS'
    );
    const verdict = evaluateBitbucketMergeCheck(ctx, status);
    assert.equal(verdict.success, false);
    assert.match(verdict.message, /ZABLOKOWAŁ MERGE/);
  });

  it('allows Bitbucket PR merge when GPU intent run passes SLA (build-142)', () => {
    const ctx = extractIssueAndBuildFromPr({
      title: 'Fix swamp shader (build-142)',
      sourceBranch: 'feature/GAME-142-shader-opt',
    });
    const status = buildSandboxPrStatus(
      ctx,
      'Zweryfikuj build-142: screenshoty + wideo 6s + CUDA obliczenia'
    );
    const verdict = evaluateBitbucketMergeCheck(ctx, status);
    assert.equal(verdict.success, true);
    assert.match(verdict.message, /PASSED/);
  });

  it('generates deterministic HMAC-SHA256 bridge signatures', () => {
    const sig = signBridgeMessage('GET:GAME-142', 'secret-123');
    assert.equal(sig.length, 64);
  });
});
