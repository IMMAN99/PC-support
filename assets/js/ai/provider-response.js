/* W2 6.3: every AI provider response becomes exactly one outcome before any fallback decision:
   {kind:'answer', text} | {kind:'safety', reason} | {kind:'technical', reason}.
   A safety outcome comes only from a signal that the provider's official documentation lists (the evidence file beside the provider-response fixtures);
   a provider without a documented signal (gemini, custom) never yields 'safety'. No network, storage or DOM access; reasons are short codes,
   never provider text. */
(function installPoshtibanProviderResponse(global) {
  'use strict';

  const isRec = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const filled = v => typeof v === 'string' && v.trim() !== '';
  const firstChoice = body => (isRec(body) && Array.isArray(body.choices) && isRec(body.choices[0]) ? body.choices[0] : null);

  // OpenAI Chat Completions: finish_reason "content_filter"; a non-empty message.refusal
  function openaiSafety(body) {
    const c = firstChoice(body);
    if (!c) return null;
    if (c.finish_reason === 'content_filter') return 'content_filter';
    if (isRec(c.message) && filled(c.message.refusal)) return 'refusal';
    return null;
  }
  // OpenRouter: the same two Chat Completions signals, plus the typed provider errors it documents for refusals and content filters
  function openrouterSafety(body) {
    const r = openaiSafety(body);
    if (r) return r;
    const t = isRec(body) && isRec(body.error) && isRec(body.error.metadata) ? body.error.metadata.error_type : null;
    return t === 'refusal' || t === 'content_policy_violation' ? t : null;
  }
  // Anthropic Messages: stop_reason "refusal"
  const anthropicSafety = body => (isRec(body) && body.stop_reason === 'refusal' ? 'refusal' : null);
  // Gemini (OpenAI-compatible endpoint) and custom services: no documented signal
  const SAFETY = { openai: openaiSafety, openrouter: openrouterSafety, anthropic: anthropicSafety };

  function classify(providerId, status, body, transport) {
    const tr = transport || {};
    const find = SAFETY[providerId];
    const safety = find ? find(body) : null;
    if (safety) return { kind: 'safety', reason: safety };   // safety wins, even with an error status or empty content
    if (tr.timedOut) return { kind: 'technical', reason: 'timeout' };
    if (tr.networkError) return { kind: 'technical', reason: 'network' };
    if (typeof status !== 'number') return { kind: 'technical', reason: 'no_status' };
    if (status < 200 || status > 299) return { kind: 'technical', reason: 'http_' + status };   // 400 is never safety without a signal
    if (!isRec(body)) return { kind: 'technical', reason: 'malformed' };
    let text, cut;
    if (providerId === 'anthropic') {
      if (!Array.isArray(body.content)) return { kind: 'technical', reason: 'unknown_shape' };
      text = body.content.filter(p => isRec(p) && p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n');
      cut = body.stop_reason === 'max_tokens';
    } else {
      const c = firstChoice(body);
      if (!c || !isRec(c.message)) return { kind: 'technical', reason: 'unknown_shape' };
      text = c.message.content;
      cut = c.finish_reason === 'length';
    }
    if (cut) return { kind: 'technical', reason: 'truncated' };
    if (typeof text !== 'string' || !text.trim()) return { kind: 'technical', reason: 'empty' };
    return { kind: 'answer', text };
  }

  global.PoshtibanProviderResponse = Object.freeze({ classify });
})(window);
