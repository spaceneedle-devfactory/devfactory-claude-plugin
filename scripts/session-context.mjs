#!/usr/bin/env node
// SessionStart hook — auto-loads Dev Factory context when the working folder is connected
// (devfactory-df.config.json present) and adds a short Logbook briefing when the user is signed in.
// Prints nothing for a non-DevFactory folder without Logbook access, so other projects stay clean.
// Stdout is injected into Claude's context at session start.
'use strict';

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

// ---- 1. connected-folder context (unchanged behaviour) ----
function connectedFolderContext() {
  const cfgPath = resolve(projectDir, 'devfactory-df.config.json');
  if (!existsSync(cfgPath)) return '';

  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  } catch {
    return '[devfactory] devfactory-df.config.json exists but is invalid JSON — re-run /devfactory:connect before any Dev Factory work.';
  }

  const envFile = resolve(projectDir, '.env');
  let hasKey = Boolean(process.env.DEVFACTORY_PROJECT_KEY);
  if (!hasKey && existsSync(envFile)) {
    hasKey = /^\s*DEVFACTORY_PROJECT_KEY\s*=\s*\S/m.test(readFileSync(envFile, 'utf8'));
  }

  return `[devfactory] This folder is connected to Dev Factory project "${cfg.projectId}" (env: ${cfg.environmentId || 'dev'}).
Before ANY Dev Factory work, read the devfactory skill (platform rules, data-plane grammar, admin requests).
Project key in .env: ${hasKey ? 'present' : 'MISSING — the platform admin issues it; ask the user to request one before data-plane calls'}.
Tooling: node "\${CLAUDE_PLUGIN_ROOT}/scripts/devfactory-call.mjs" (calls) · devfactory-smoke.mjs (read-only health).
User-facing commands: /devfactory:connect /devfactory:status /devfactory:data /devfactory:ai /devfactory:new-app /devfactory:publish /devfactory:observability /devfactory:diagnose.
The user is a dev with NO AWS/kubectl and Console access LIMITED to the Releases screen (publish/promote/rollback in dev and qa — dictate the clicks). Everything else Entra-gated (provisioning, keys, AI enable, PROD releases, panels) belongs to the platform ADMIN: draft admin requests for them; you do everything else and prove it by API with real responses.`;
}

// ---- 2. Logbook briefing (route 11 of the Logbook contract) ----
// Dynamic import inside try/catch: whatever happens here, part 1 above is still printed.
// Silent without a token or API address, and bounded by a hard deadline so a slow network never delays the session.
async function logbookBriefing() {
  try {
    const lib = await import('./logbook-hooks-lib.mjs');
    const input = await lib.readStdinJson(200);
    const timeoutMs = Number(process.env.DEVFACTORY_LOGBOOK_HOOK_TIMEOUT_MS) > 0 ? Number(process.env.DEVFACTORY_LOGBOOK_HOOK_TIMEOUT_MS) : lib.SESSION_TIMEOUT_MS;
    const folders = [typeof input.cwd === 'string' ? input.cwd : null, process.env.CLAUDE_PROJECT_DIR, process.cwd()].filter(Boolean);
    const { output } = await lib.withDeadline(lib.runSessionBriefing({ folders, timeoutMs }), timeoutMs + 500);
    return output || '';
  } catch {
    return '';
  }
}

const parts = [connectedFolderContext(), await logbookBriefing()].filter(Boolean);
// Exit only after stdout is flushed (pipes may be asynchronous on Windows).
if (parts.length) process.stdout.write(`${parts.join('\n\n')}\n`, () => process.exit(0));
else process.exit(0);
