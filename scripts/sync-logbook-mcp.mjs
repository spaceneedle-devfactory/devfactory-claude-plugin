#!/usr/bin/env node
// Refreshes the bundled copy of the devfactory-logbook MCP server (mcp/logbook/) from its source of truth,
// the sibling checkout devfactory-workspaces/mcp. The plugin is installed by cloning this repository with no
// `npm install` step, so the server ships as plain files here.
//
//   node scripts/sync-logbook-mcp.mjs                 copy source -> mcp/logbook (bin/ and src/ only, no tests)
//   node scripts/sync-logbook-mcp.mjs --check         exit 1 (and list the differences) when the copy is stale
//   node scripts/sync-logbook-mcp.mjs --source <dir>  another checkout of devfactory-workspaces/mcp
//   env DEVFACTORY_WORKSPACES_MCP also names the source directory
'use strict';

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(here, '..');
export const DEFAULT_SOURCE = path.resolve(PLUGIN_ROOT, '..', 'devfactory-workspaces', 'mcp');
export const DEFAULT_DEST = path.join(PLUGIN_ROOT, 'mcp', 'logbook');

// Runtime folders mirrored from the source (tests, agent snippets and instructions stay in the source repo).
export const MIRRORED_DIRS = ['bin', 'src'];
export const MARKER_FILE = 'GENERATED.md';

const MARKER = [
  '# Generated copy',
  '',
  'This folder is a copy of the `devfactory-logbook` MCP server. Do not edit it here.',
  'The source of truth is `devfactory-workspaces/mcp` (folders `bin/` and `src/`).',
  'Refresh it with `node scripts/sync-logbook-mcp.mjs` and verify it with `node scripts/sync-logbook-mcp.mjs --check`.',
  '',
].join('\n');

const toLf = (text) => text.replace(/\r\n/g, '\n');

function listFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** Map of relative path -> LF text for what the copy must contain, read from the source checkout. */
export function expectedFiles(source) {
  const files = new Map();
  for (const dir of MIRRORED_DIRS) {
    for (const rel of listFiles(path.join(source, dir))) {
      files.set(`${dir}/${rel}`, toLf(readFileSync(path.join(source, dir, rel), 'utf8')));
    }
  }
  if (files.size === 0) throw new Error(`no ${MIRRORED_DIRS.join('/')} files under ${source}`);
  files.set(MARKER_FILE, MARKER);
  return files;
}

/** Files of the existing copy, same shape. */
export function actualFiles(dest) {
  const files = new Map();
  for (const rel of listFiles(dest)) files.set(rel, toLf(readFileSync(path.join(dest, rel), 'utf8')));
  return files;
}

/** {missing, changed, extra}: relative paths. Empty arrays everywhere = the copy is current. */
export function diffTrees(expected, actual) {
  const missing = [];
  const changed = [];
  const extra = [];
  for (const [rel, text] of expected) {
    if (!actual.has(rel)) missing.push(rel);
    else if (actual.get(rel) !== text) changed.push(rel);
  }
  for (const rel of actual.keys()) if (!expected.has(rel)) extra.push(rel);
  return { missing, changed, extra };
}

export function isCurrent(diff) {
  return diff.missing.length === 0 && diff.changed.length === 0 && diff.extra.length === 0;
}

export function syncCopy({ source = DEFAULT_SOURCE, dest = DEFAULT_DEST, check = false } = {}) {
  const expected = expectedFiles(source);
  const diff = diffTrees(expected, actualFiles(dest));
  if (check || isCurrent(diff)) return { diff, wrote: false };
  for (const rel of diff.extra) rmSync(path.join(dest, rel), { force: true });
  for (const rel of [...diff.missing, ...diff.changed]) {
    const target = path.join(dest, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, expected.get(rel), 'utf8');
  }
  return { diff, wrote: true };
}

function main(argv) {
  const check = argv.includes('--check');
  const sourceIdx = argv.indexOf('--source');
  const source = path.resolve(sourceIdx >= 0 ? argv[sourceIdx + 1] || '' : process.env.DEVFACTORY_WORKSPACES_MCP || DEFAULT_SOURCE);
  if (!existsSync(path.join(source, 'bin'))) {
    console.error(`Source not found: ${source}\nCheck out devfactory-workspaces next to this plugin or pass --source <dir>.`);
    return 2;
  }
  let result;
  try {
    result = syncCopy({ source, check });
  } catch (e) {
    console.error(`sync failed: ${e.message}`);
    return 2;
  }
  const { diff } = result;
  const lines = [
    ...diff.missing.map((f) => `  missing  ${f}`),
    ...diff.changed.map((f) => `  changed  ${f}`),
    ...diff.extra.map((f) => `  extra    ${f}`),
  ];
  if (check) {
    if (isCurrent(diff)) {
      console.log('mcp/logbook is up to date with the source.');
      return 0;
    }
    console.error(`mcp/logbook differs from ${source}:\n${lines.join('\n')}\nRun: node scripts/sync-logbook-mcp.mjs`);
    return 1;
  }
  console.log(isCurrent(diff) && !result.wrote && lines.length === 0 ? 'mcp/logbook already up to date.' : `mcp/logbook refreshed from ${source}:\n${lines.join('\n')}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
