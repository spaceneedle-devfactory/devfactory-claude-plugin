// scripts/sync-logbook-mcp.mjs: copy and --check, on temporary trees, plus the real bundled copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { diffTrees, expectedFiles, actualFiles, isCurrent, syncCopy, MARKER_FILE, DEFAULT_SOURCE, DEFAULT_DEST } from '../scripts/sync-logbook-mcp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNC = path.join(root, 'scripts', 'sync-logbook-mcp.mjs');

function fakeSource() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-sync-'));
  const src = path.join(dir, 'mcp');
  fs.mkdirSync(path.join(src, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(src, 'src'), { recursive: true });
  fs.mkdirSync(path.join(src, 'test'), { recursive: true });
  fs.mkdirSync(path.join(src, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(src, 'bin', 'server.mjs'), "import '../src/a.mjs';\r\n"); // CRLF on purpose
  fs.writeFileSync(path.join(src, 'src', 'a.mjs'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(src, 'test', 'a.test.mjs'), 'tests never ship\n');
  fs.writeFileSync(path.join(src, 'agents', 'codex.md'), 'snippets never ship\n');
  fs.writeFileSync(path.join(src, 'package.json'), '{}\n');
  return { dir, src, dest: path.join(dir, 'plugin', 'mcp', 'logbook'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('diffTrees reports missing, changed and extra files', () => {
  const diff = diffTrees(new Map([['a', '1'], ['b', '2'], ['c', '3']]), new Map([['a', '1'], ['b', 'x'], ['z', '9']]));
  assert.deepEqual(diff, { missing: ['c'], changed: ['b'], extra: ['z'] });
  assert.equal(isCurrent(diff), false);
  assert.equal(isCurrent(diffTrees(new Map([['a', '1']]), new Map([['a', '1']]))), true);
});

test('syncCopy copies only bin/ and src/ (LF), adds the marker, removes extras; --check never writes', () => {
  const f = fakeSource();
  try {
    const expected = expectedFiles(f.src);
    assert.deepEqual([...expected.keys()].sort(), ['GENERATED.md', 'bin/server.mjs', 'src/a.mjs']);
    assert.equal(expected.get('bin/server.mjs'), "import '../src/a.mjs';\n", 'CRLF normalised to LF');

    const checked = syncCopy({ source: f.src, dest: f.dest, check: true });
    assert.equal(isCurrent(checked.diff), false);
    assert.equal(fs.existsSync(f.dest), false, '--check does not write');

    const wrote = syncCopy({ source: f.src, dest: f.dest });
    assert.equal(wrote.wrote, true);
    assert.deepEqual([...actualFiles(f.dest).keys()].sort(), ['GENERATED.md', 'bin/server.mjs', 'src/a.mjs']);
    assert.equal(isCurrent(syncCopy({ source: f.src, dest: f.dest, check: true }).diff), true);
    assert.equal(/\r/.test(fs.readFileSync(path.join(f.dest, 'bin', 'server.mjs'), 'utf8')), false);

    // drift: edited file, stray file, deleted file
    fs.writeFileSync(path.join(f.dest, 'src', 'a.mjs'), 'export const a = 2;\n');
    fs.writeFileSync(path.join(f.dest, 'src', 'stray.mjs'), 'x\n');
    fs.rmSync(path.join(f.dest, MARKER_FILE));
    const drift = syncCopy({ source: f.src, dest: f.dest, check: true }).diff;
    assert.deepEqual(drift, { missing: [MARKER_FILE], changed: ['src/a.mjs'], extra: ['src/stray.mjs'] });
    syncCopy({ source: f.src, dest: f.dest });
    assert.equal(isCurrent(syncCopy({ source: f.src, dest: f.dest, check: true }).diff), true);
    assert.equal(fs.existsSync(path.join(f.dest, 'src', 'stray.mjs')), false);
  } finally {
    f.cleanup();
  }
});

test('CLI: --check exits 1 when stale (listing the files), 0 when current; missing source exits 2', () => {
  const f = fakeSource();
  try {
    const stale = spawnSync(process.execPath, [SYNC, '--check', '--source', f.src], { encoding: 'utf8' });
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /differs from/);
    const missing = spawnSync(process.execPath, [SYNC, '--check', '--source', path.join(f.dir, 'nowhere')], { encoding: 'utf8' });
    assert.equal(missing.status, 2);
  } finally {
    f.cleanup();
  }
});

test('the bundled copy has no tests, no package.json, only runtime files, and matches the sibling source when it is checked out', () => {
  const files = [...actualFiles(DEFAULT_DEST).keys()];
  assert.ok(files.includes('bin/devfactory-logbook-mcp.mjs'));
  assert.ok(files.includes('src/server.mjs'));
  assert.ok(files.includes(MARKER_FILE));
  assert.equal(files.some((f) => /test|package\.json|agents|instructions/.test(f)), false);
  assert.equal(files.every((f) => /^(bin|src)\//.test(f) || f === MARKER_FILE), true);
  if (fs.existsSync(path.join(DEFAULT_SOURCE, 'bin'))) {
    const result = spawnSync(process.execPath, [SYNC, '--check'], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  }
});
