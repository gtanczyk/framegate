#!/usr/bin/env node
// Optional CLI smoke-test: pre-provision the FrameGate intent-planner Managed Agent inside a
// customer Anthropic workspace to verify Managed Agents access locally.
//
// In production, FrameGate uses 100% BYOK (zero vendor infra): each Jira Admin pastes their own
// workspace sk-ant-... key in Jira Settings -> Apps -> FrameGate Compute & FinOps (stored encrypted
// per installation via Forge kvs.setSecret), and FrameGate provisions + caches the Managed Agent
// and Environment automatically on first use.
//
//   cd forge-app && npm install
//   ANTHROPIC_API_KEY=sk-ant-... node --import tsx ../infra/setup-planner-agent.mjs
import Anthropic from '@anthropic-ai/sdk';
import {
  PLANNER_ENVIRONMENT_DEFINITION,
  plannerAgentDefinition,
} from '../forge-app/src/agent/intentPlanner.ts';

const model = process.env.FRAMEGATE_PLANNER_MODEL || 'claude-opus-5-5';
const client = new Anthropic();

const environment = await client.beta.environments.create(PLANNER_ENVIRONMENT_DEFINITION);
const agent = await client.beta.agents.create(plannerAgentDefinition(model));

console.log(`Created environment ${environment.id} and agent ${agent.id} (model ${model}).`);
console.log('\nFor Jira installations (BYOK):');
console.log('  Paste your ANTHROPIC_API_KEY in Jira Settings -> Apps -> FrameGate Compute & FinOps.');
console.log('  FrameGate provisions and caches the Managed Agent automatically per Jira tenant.');
