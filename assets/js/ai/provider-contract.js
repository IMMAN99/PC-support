/* Provider-neutral contract v1. This module has no network or storage access. */
(function installPoshtibanAiContract(global) {
  'use strict';

  const VERSION = 1;
  const REQUEST_TYPES = new Set(['text', 'vision', 'chat']);
  const RESULT_STATUSES = new Set([
    'success', 'fallback', 'error', 'timeout', 'cancelled', 'unsupported', 'invalid_response'
  ]);
  const ROUTE_SOURCES = new Set([
    'provider', 'mock', 'local_rules', 'local_model', 'ocr', 'none'
  ]);
  const RISK_LEVELS = new Set(['low', 'medium', 'high', 'unknown']);
  const EVIDENCE_SOURCES = new Set([
    'user_text', 'image_observation', 'ocr', 'synthetic'
  ]);
  const providers = new Map();

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function hasOnlyKeys(value, allowedKeys) {
    return isRecord(value) && Object.keys(value).every(key => allowedKeys.includes(key));
  }

  function nonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  function validateRequest(request) {
    if (!hasOnlyKeys(request, ['contractVersion', 'type', 'input'])) {
      return { ok: false, code: 'INVALID_REQUEST_SHAPE' };
    }
    if (request.contractVersion !== VERSION) {
      return { ok: false, code: 'UNSUPPORTED_CONTRACT_VERSION' };
    }
    if (!REQUEST_TYPES.has(request.type)) {
      return { ok: false, code: 'UNSUPPORTED_REQUEST_TYPE' };
    }
    if (!isRecord(request.input)) {
      return { ok: false, code: 'INVALID_REQUEST_INPUT' };
    }

    if (request.type === 'text') {
      return hasOnlyKeys(request.input, ['text']) && nonEmptyString(request.input.text)
        ? { ok: true }
        : { ok: false, code: 'INVALID_TEXT_INPUT' };
    }

    if (request.type === 'vision') {
      const input = request.input;
      const allowed = hasOnlyKeys(input, ['image', 'notes']);
      const image = input.image;
      const imageOk = hasOnlyKeys(image, ['mimeType', 'base64'])
        && ['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType)
        && typeof image.base64 === 'string'
        && /^[A-Za-z0-9+/]+={0,2}$/.test(image.base64);
      const notesOk = input.notes === undefined || typeof input.notes === 'string';
      return allowed && imageOk && notesOk
        ? { ok: true }
        : { ok: false, code: 'INVALID_VISION_INPUT' };
    }

    const input = request.input;
    if (!hasOnlyKeys(input, ['messages']) || !Array.isArray(input.messages)
        || input.messages.length < 1 || input.messages.length > 10) {
      return { ok: false, code: 'INVALID_CHAT_INPUT' };
    }
    const messagesOk = input.messages.every(message =>
      hasOnlyKeys(message, ['role', 'content'])
      && ['user', 'assistant'].includes(message.role)
      && nonEmptyString(message.content)
    );
    return messagesOk
      ? { ok: true }
      : { ok: false, code: 'INVALID_CHAT_MESSAGE' };
  }

  function validateReport(report) {
    const keys = ['summary', 'evidence', 'hypotheses', 'risk', 'actions', 'limitations', 'questions'];
    if (!hasOnlyKeys(report, keys)
        || !nonEmptyString(report.summary)
        || !Array.isArray(report.evidence)
        || !Array.isArray(report.hypotheses)
        || !RISK_LEVELS.has(report.risk)
        || !Array.isArray(report.actions)
        || !Array.isArray(report.limitations)
        || !Array.isArray(report.questions)) {
      return { ok: false, code: 'INVALID_REPORT_SHAPE' };
    }

    const evidenceOk = report.evidence.every(item =>
      hasOnlyKeys(item, ['text', 'source'])
      && nonEmptyString(item.text)
      && EVIDENCE_SOURCES.has(item.source)
    );
    const hypothesesOk = report.hypotheses.every(item =>
      hasOnlyKeys(item, ['text', 'evidenceRefs'])
      && nonEmptyString(item.text)
      && Array.isArray(item.evidenceRefs)
      && item.evidenceRefs.every(index => Number.isInteger(index) && index >= 0 && index < report.evidence.length)
    );
    const actionsOk = report.actions.every(item =>
      hasOnlyKeys(item, ['text', 'risk', 'stopCondition'])
      && nonEmptyString(item.text)
      && RISK_LEVELS.has(item.risk)
      && nonEmptyString(item.stopCondition)
    );
    const stringsOk = list => list.every(nonEmptyString);
    return evidenceOk && hypothesesOk && actionsOk
      && stringsOk(report.limitations) && stringsOk(report.questions)
      ? { ok: true }
      : { ok: false, code: 'INVALID_REPORT_CONTENT' };
  }

  function validateOutcome(outcome) {
    if (!hasOnlyKeys(outcome, ['contractVersion', 'status', 'route', 'report', 'error'])
        || outcome.contractVersion !== VERSION
        || !RESULT_STATUSES.has(outcome.status)
        || !hasOnlyKeys(outcome.route, ['requestedProviderId', 'actualProviderId', 'source', 'modelId'])
        || !ROUTE_SOURCES.has(outcome.route.source)) {
      return { ok: false, code: 'INVALID_OUTCOME_SHAPE' };
    }

    const idOk = value => value === null || (typeof value === 'string' && /^[a-z0-9-]{1,48}$/.test(value));
    if (!idOk(outcome.route.requestedProviderId)
        || !idOk(outcome.route.actualProviderId)
        || !(outcome.route.modelId === null || typeof outcome.route.modelId === 'string')) {
      return { ok: false, code: 'INVALID_OUTCOME_ROUTE' };
    }

    if (outcome.status === 'success' || outcome.status === 'fallback') {
      const reportCheck = validateReport(outcome.report);
      if (!reportCheck.ok || !(outcome.error === null || hasOnlyKeys(outcome.error, ['code', 'retryable']))) {
        return { ok: false, code: reportCheck.code || 'INVALID_OUTCOME_ERROR' };
      }
      if (outcome.status === 'success' && outcome.error !== null) {
        return { ok: false, code: 'SUCCESS_WITH_ERROR' };
      }
      if (outcome.status === 'fallback' && outcome.route.source === 'provider') {
        return { ok: false, code: 'FALLBACK_MISLABELED_AS_PROVIDER' };
      }
      if (outcome.error !== null
          && (!/^[A-Z0-9_]{1,64}$/.test(outcome.error.code || '') || typeof outcome.error.retryable !== 'boolean')) {
        return { ok: false, code: 'INVALID_OUTCOME_ERROR' };
      }
    } else if (outcome.report !== null
        || !hasOnlyKeys(outcome.error, ['code', 'retryable'])
        || !/^[A-Z0-9_]{1,64}$/.test(outcome.error.code || '')
        || typeof outcome.error.retryable !== 'boolean') {
      return { ok: false, code: 'INVALID_FAILURE_OUTCOME' };
    }
    return { ok: true };
  }

  class ProviderError extends Error {
    constructor(code, retryable = false) {
      super(code);
      this.name = 'ProviderError';
      this.code = code;
      this.retryable = Boolean(retryable);
    }
  }

  function makeOutcome({
    status, requestedProviderId = null, actualProviderId = null,
    source = 'none', modelId = null, report = null, error = null
  }) {
    return {
      contractVersion: VERSION,
      status,
      route: { requestedProviderId, actualProviderId, source, modelId },
      report,
      error: error ? {
        code: /^[A-Z0-9_]{1,64}$/.test(error.code || '') ? error.code : 'PROVIDER_ERROR',
        retryable: Boolean(error.retryable)
      } : null
    };
  }

  function registerProvider(provider) {
    if (!isRecord(provider)
        || typeof provider.id !== 'string'
        || !/^[a-z0-9-]{1,48}$/.test(provider.id)
        || !ROUTE_SOURCES.has(provider.source)
        || !isRecord(provider.capabilities)
        || typeof provider.generate !== 'function') {
      throw new ProviderError('INVALID_PROVIDER_ADAPTER', false);
    }
    providers.set(provider.id, provider);
  }

  function failure(status, requestedProviderId, actualProviderId, source, code, retryable = false) {
    return makeOutcome({
      status, requestedProviderId, actualProviderId, source,
      error: { code, retryable }
    });
  }

  async function runProviderRequest(providerId, request, options = {}) {
    const requestCheck = validateRequest(request);
    if (!requestCheck.ok) {
      return failure('error', providerId, null, 'none', requestCheck.code, false);
    }

    const provider = providers.get(providerId);
    if (!provider) {
      return failure('unsupported', providerId, null, 'none', 'PROVIDER_NOT_REGISTERED', false);
    }
    if (provider.capabilities[request.type] !== true) {
      return failure('unsupported', providerId, provider.id, provider.source, 'CAPABILITY_UNSUPPORTED', false);
    }
    if (options.signal?.aborted) {
      return failure('cancelled', providerId, provider.id, provider.source, 'REQUEST_CANCELLED', false);
    }

    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, options.timeoutMs) : 8000;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timeoutId = null;
    let abortHandler = null;
    const races = [Promise.resolve().then(() => provider.generate(request, {
      signal: controller?.signal || options.signal || null,
      scenario: options.scenario || 'success'
    }))];

    races.push(new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        controller?.abort();
        reject(new ProviderError('REQUEST_TIMEOUT', true));
      }, timeoutMs);
    }));

    if (options.signal) {
      races.push(new Promise((_, reject) => {
        abortHandler = () => {
          controller?.abort();
          reject(new ProviderError('REQUEST_CANCELLED', false));
        };
        options.signal.addEventListener('abort', abortHandler, { once: true });
      }));
    }

    let report;
    try {
      report = await Promise.race(races);
    } catch (error) {
      const code = error instanceof ProviderError ? error.code : 'PROVIDER_ERROR';
      const status = code === 'REQUEST_TIMEOUT' ? 'timeout'
        : code === 'REQUEST_CANCELLED' ? 'cancelled' : 'error';
      return failure(status, providerId, provider.id, provider.source,
        code, error instanceof ProviderError && error.retryable);
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (options.signal && abortHandler) {
        options.signal.removeEventListener('abort', abortHandler);
      }
    }

    const reportCheck = validateReport(report);
    if (!reportCheck.ok) {
      return failure('invalid_response', providerId, provider.id,
        provider.source, 'INVALID_PROVIDER_RESPONSE', false);
    }

    const outcome = makeOutcome({
      status: 'success', requestedProviderId: providerId,
      actualProviderId: provider.id, source: provider.source,
      modelId: provider.modelId || null, report, error: null
    });
    return validateOutcome(outcome).ok
      ? outcome
      : failure('invalid_response', providerId, provider.id,
        provider.source, 'INVALID_OUTCOME_SCHEMA', false);
  }

  async function runWithFallback(providerId, request, options = {}) {
    const primary = await runProviderRequest(providerId, request, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      scenario: options.primaryScenario || 'success'
    });
    if (primary.status === 'success') return primary;
    if (!['error', 'timeout', 'invalid_response'].includes(primary.status)
        || !options.fallbackProviderId) {
      return primary;
    }

    const fallback = await runProviderRequest(options.fallbackProviderId, request, {
      timeoutMs: options.fallbackTimeoutMs || options.timeoutMs,
      scenario: options.fallbackScenario || 'success'
    });
    if (fallback.status !== 'success') return primary;

    const combined = {
      ...fallback,
      status: 'fallback',
      route: { ...fallback.route, requestedProviderId: providerId },
      error: primary.error
    };
    return validateOutcome(combined).ok
      ? combined
      : failure('invalid_response', providerId,
        fallback.route.actualProviderId, fallback.route.source,
        'INVALID_FALLBACK_SCHEMA', false);
  }

  global.PoshtibanAI = Object.freeze({
    contractVersion: VERSION,
    validateRequest,
    validateReport,
    validateOutcome,
    registerProvider,
    runProviderRequest,
    runWithFallback,
    getProviderIds: () => Array.from(providers.keys()),
    ProviderError
  });
})(window);
