/* Deterministic test provider. It never inspects or echoes request data and never performs I/O. */
(function installPoshtibanAiMock(global) {
  'use strict';

  const ai = global.PoshtibanAI;
  if (!ai) throw new Error('AI_CONTRACT_MODULE_MISSING');

  function createDeterministicMockProvider({
    id = 'mock', source = 'mock', marker = 'fixture'
  } = {}) {
    return {
      id,
      source,
      modelId: null,
      capabilities: { text: true, vision: true, chat: true },
      async generate(_request, options = {}) {
        switch (options.scenario || 'success') {
          case 'provider_error':
            throw new ai.ProviderError('MOCK_PROVIDER_ERROR', true);
          case 'timeout':
            return new Promise(() => {});
          case 'malformed':
            return { summary: 'Malformed mock response' };
          case 'success':
            return {
              summary: `Deterministic test fixture (${marker}); no diagnosis was performed.`,
              evidence: [{
                text: 'Synthetic test fixture only; no user text or image was analyzed.',
                source: 'synthetic'
              }],
              hypotheses: [],
              risk: 'unknown',
              actions: [{
                text: 'No real-world action is recommended by the mock provider.',
                risk: 'unknown',
                stopCondition: 'Stop if this test result is shown as a real diagnosis.'
              }],
              limitations: ['Deterministic mock only; no external model or service was used.'],
              questions: []
            };
          default:
            throw new ai.ProviderError('MOCK_SCENARIO_UNSUPPORTED', false);
        }
      }
    };
  }

  ai.registerProvider(createDeterministicMockProvider({ id: 'mock', marker: 'primary' }));
  ai.registerProvider(createDeterministicMockProvider({
    id: 'local-rules-mock', source: 'local_rules', marker: 'local-fallback'
  }));
})(window);
