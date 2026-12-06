#!/usr/bin/env node
// devfactory-logbook: MCP server (stdio) for the Dev Factory Logbook. Zero runtime dependencies, Node >= 22.
// Protocol traffic goes to stdout; nothing else may be written there.

import { createRuntime } from '../src/runtime.mjs';
import { serveStdio } from '../src/server.mjs';

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  process.stderr.write(`devfactory-logbook needs Node.js 22 or newer (found ${process.versions.node}).\n`);
  process.exit(1);
}

// A broken pipe on stdout (the client went away) must end the process quietly.
process.stdout.on('error', () => process.exit(0));
process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});

await serveStdio({ runtime: createRuntime() });
// Exit once stdout is flushed (pipes may be asynchronous on Windows).
process.stdout.write('', () => process.exit(0));
