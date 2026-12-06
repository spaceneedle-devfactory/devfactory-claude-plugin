#!/usr/bin/env node
// UserPromptSubmit hook - periodic Logbook inbox check while the user works.
// Runs on every prompt but does network work at most every N minutes (env DEVFACTORY_LOGBOOK_CHECK_MINUTES,
// default 10; "off" disables; 0 = every prompt). Prints nothing unless there is a NEW inbox item that was not
// announced before; then stdout is a compact context note so the agent tells the user.
// It never blocks the prompt: always exit code 0 (exit 2 would block a UserPromptSubmit hook), hard deadline,
// silent on missing token or unreachable API. Docs: https://code.claude.com/docs/en/hooks (UserPromptSubmit).
'use strict';

async function main() {
  const lib = await import('./logbook-hooks-lib.mjs');
  await lib.readStdinJson(200); // drain the hook input (session_id, cwd, prompt...); nothing in it is needed or stored
  const configured = Number(process.env.DEVFACTORY_LOGBOOK_HOOK_TIMEOUT_MS);
  const timeoutMs = configured > 0 ? configured : lib.CHECK_TIMEOUT_MS;
  const { output } = await lib.withDeadline(lib.runInboxCheck({ timeoutMs }), timeoutMs + 500);
  return output || '';
}

let text = '';
try {
  text = await main();
} catch {
  // never break the user's prompt
}
// Exit only after stdout is flushed (pipes may be asynchronous on Windows).
if (text) process.stdout.write(`${text}\n`, () => process.exit(0));
else process.exit(0);
