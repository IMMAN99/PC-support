#!/usr/bin/env node
// Offline-only adapter smoke test: validates pilot requests through the existing
// provider-neutral contract and deterministic mock. It never calls fetch.
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');

async function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!Array.isArray(payload.requests)) throw new Error('requests must be an array');
  let fetchCalls = 0;
  const guardedFetch = async () => {
    fetchCalls += 1;
    throw new Error('NETWORK_FORBIDDEN_IN_OFFLINE_BENCHMARK_TEST');
  };
  const sandbox = {
    window: { fetch: guardedFetch },
    fetch: guardedFetch,
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.createContext(sandbox);
  const contractPath = `${__dirname}/../../assets/js/ai/provider-contract.js`;
  const mockPath = `${__dirname}/../../assets/js/ai/mock-provider.js`;
  vm.runInContext(fs.readFileSync(contractPath, 'utf8'), sandbox, { filename: contractPath });
  vm.runInContext(fs.readFileSync(mockPath, 'utf8'), sandbox, { filename: mockPath });

  const AI = sandbox.window.PoshtibanAI;
  if (!AI || AI.contractVersion !== 1 || !AI.getProviderIds().includes('mock')) {
    throw new Error('provider-neutral contract or mock provider is unavailable');
  }

  let imageCount = 0;
  for (const [index, request] of payload.requests.entries()) {
    const requestCheck = AI.validateRequest(request);
    if (!requestCheck.ok) throw new Error(`request ${index} invalid: ${requestCheck.code}`);
    if (request.type === 'vision') imageCount += 1;
    const outcome = await AI.runProviderRequest('mock', request, { timeoutMs: 1000 });
    if (outcome.status !== 'success' || outcome.route.source !== 'mock') {
      throw new Error(`request ${index} did not return a mock success`);
    }
    if (!AI.validateOutcome(outcome).ok) throw new Error(`request ${index} produced an invalid outcome`);
    if (!outcome.report.summary.includes('no diagnosis was performed')) {
      throw new Error(`request ${index} mock output could be mistaken for a diagnosis`);
    }
    const rendered = JSON.stringify(outcome);
    const rawText = request.type === 'text' ? request.input.text : request.input.notes;
    const imageData = request.type === 'vision' ? request.input.image.base64 : '';
    if ((rawText && rendered.includes(rawText)) || (imageData && rendered.includes(imageData))) {
      throw new Error(`request ${index} content was echoed by the mock`);
    }
  }
  if (fetchCalls !== 0) throw new Error(`network calls detected: ${fetchCalls}`);
  if (payload.expectedCount !== payload.requests.length) throw new Error('case count mismatch');
  if (payload.expectedImageCount !== imageCount) throw new Error('image case count mismatch');

  process.stdout.write(JSON.stringify({
    status: 'PASS',
    requestCount: payload.requests.length,
    imageRequestCount: imageCount,
    providerIds: AI.getProviderIds(),
    fetchCalls,
    note: 'Deterministic mock only; no model answer or diagnosis was evaluated.'
  }) + '\n');
}

main().catch(error => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
