#!/usr/bin/env node
// Optional: pre-provision the FrameGate intent-planner Managed Agent and print the Forge
// variables that pin it. Without this the Forge app creates the agent on first use and
// caches the ids in Forge storage, so running this is only needed when you want the agent
// managed outside the app (or to check that your API key has Managed Agents access).
//
//   cd forge-app && npm install
//   ANTHROPIC_API_KEY=... node --import tsx ../infra/setup-planner-agent.mjs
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
console.log('\nPin them in Forge (run inside forge-app/):');
console.log(`  forge variables set -e development FRAMEGATE_PLANNER_AGENT_ID ${agent.id}`);
console.log(`  forge variables set -e development FRAMEGATE_PLANNER_ENVIRONMENT_ID ${environment.id}`);
