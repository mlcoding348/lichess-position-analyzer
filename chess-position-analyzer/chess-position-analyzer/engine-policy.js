/**
 * Deprecated compatibility shim — canonical policy now lives in `policy.js`.
 * Do NOT define or duplicate per-mode flags here.
 */
(() => {
  const api = globalThis.ChessAnalyzerPolicy;
  if (!api) {
    throw new Error('Load policy.js before engine-policy.js.');
  }
  globalThis.LichessEnginePolicy = Object.freeze({
    DEFAULT_POLICY: api.DEFAULT_POLICY,
    MODE_ENGINE_POLICY: api.DEFAULT_POLICY.lichess,
    computeEngineAllowed: api.computeEngineAllowed,
  });
})();
