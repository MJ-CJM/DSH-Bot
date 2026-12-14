import { readFileSync } from 'node:fs';
import { improvedRoutingPolicy } from './routing-policy-v2.mjs';

const modelUrl = new URL('../issue-44-trained-router/router-model.json', import.meta.url);
export const trainedRouterModel = JSON.parse(readFileSync(modelUrl, 'utf8'));

// Trained policy: Layer-0 Ontology/Tool Hard Guardrails (steps required/preferred/interchangeable)
// + Stage-1 PyTorch Dual-Contrastive Neural Step/Abstention Router
// + Stage-2 Causal Doubly-Robust Regret-Minimized Candidate Weights.
// Notice: phrases/cues are NOT used for inference when trainedModel is present.
export const trainedRoutingPolicy = {
  ...improvedRoutingPolicy,
  weights: trainedRouterModel.stage2Weights,
  minScore: 0.50,
  minMargin: 0.08,
  trainedModel: trainedRouterModel,
};
