// Wiring of the pieces a tool call needs: token provider, API client, folder context.

import { createApi } from './api.mjs';
import { createTokenProvider } from './auth.mjs';
import { resolveContext } from './context.mjs';
import { createAgentTokens, createIntelligenceClient } from './intelligence.mjs';

export function createRuntime({ env = process.env, cwd = () => process.cwd(), fetchImpl, runCli, timeoutMs } = {}) {
  const tokens = createTokenProvider({ env, ...(runCli ? { runCli } : {}) });
  const api = createApi({ env, tokens, ...(fetchImpl ? { fetchImpl } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
  const agentTokens = createAgentTokens({ api, tokens });
  const intelligence = createIntelligenceClient({ env, agentTokens, ...(fetchImpl ? { fetchImpl } : {}) });
  return {
    env,
    tokens,
    api,
    intelligence,
    // Re-evaluated on every call: cheap, and keeps the answer right if the environment is adjusted.
    context: () => resolveContext(env, [cwd(), env.CLAUDE_PROJECT_DIR]),
  };
}
