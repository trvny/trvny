import { EDITORS } from './identity.mjs';

const STAGES = new Set(['authorize', 'token', 'initialize', 'discover', 'tools-list', 'editorial-status', 'rejected']);

// Temporary onboarding diagnostics: bounded, private stage receipts.
// No client IDs, tokens, state, headers, IPs, URLs, payloads or post content.
export async function handshakeReceipt(env, author, stage, status, toolCount) {
  if (env.IBC_AUTH_DIAGNOSTICS !== 'true' || !EDITORS.includes(author) || !STAGES.has(stage)) return;
  try {
    await env.FEED.put('social/private/oauth-diagnostics/' + author + '/' + stage + '.json',
      JSON.stringify({ at: new Date().toISOString(), status,
        ...(stage === 'tools-list' && Number.isSafeInteger(toolCount) ? { toolCount } : {}) }),
      { httpMetadata: { contentType: 'application/json' } });
  } catch {
    // Diagnostic failure must not block authentication or tool discovery.
  }
}
