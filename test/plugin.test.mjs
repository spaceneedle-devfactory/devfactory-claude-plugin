// Plugin wiring: manifest, hooks, MCP declaration, skills, line endings, and the bundled server over stdio.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

test('manifest: version 0.2.0, valid JSON files', () => {
  const manifest = readJson('.claude-plugin/plugin.json');
  assert.equal(manifest.name, 'devfactory');
  assert.equal(manifest.version, '0.2.0');
  assert.ok(manifest.description.includes('Logbook'));
  readJson('.claude-plugin/marketplace.json');
});

test('hooks: SessionStart kept, UserPromptSubmit added, commands point to existing scripts, timeouts set', () => {
  const { hooks } = readJson('hooks/hooks.json');
  assert.deepEqual(Object.keys(hooks).sort(), ['SessionStart', 'UserPromptSubmit']);
  const expected = { SessionStart: 'session-context.mjs', UserPromptSubmit: 'logbook-check.mjs' };
  for (const [event, script] of Object.entries(expected)) {
    assert.equal(hooks[event].length, 1);
    const handler = hooks[event][0].hooks[0];
    assert.equal(handler.type, 'command');
    assert.equal(handler.command, `node "\${CLAUDE_PLUGIN_ROOT}/scripts/${script}"`);
    assert.ok(handler.timeout > 0 && handler.timeout <= 30, 'seconds');
    assert.ok(fs.existsSync(path.join(root, 'scripts', script)));
    assert.equal(hooks[event][0].matcher, undefined, 'no matcher: UserPromptSubmit has none, SessionStart runs on every source');
  }
});

test('.mcp.json: the documented shape, the bundled server, DEVFACTORY_AGENT=claude-code, no secrets', () => {
  const mcp = readJson('.mcp.json');
  const server = mcp.mcpServers['devfactory-logbook'];
  assert.equal(server.command, 'node');
  assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/mcp/logbook/bin/devfactory-logbook-mcp.mjs']);
  assert.deepEqual(server.env, { DEVFACTORY_AGENT: 'claude-code' });
  assert.ok(fs.existsSync(path.join(root, 'mcp', 'logbook', 'bin', 'devfactory-logbook-mcp.mjs')));
  assert.equal(/token|key|secret|password/i.test(JSON.stringify(mcp)), false);
});

test('skills: the logbook skill follows the format of the others; every skill still has name and description', () => {
  const dirs = fs.readdirSync(path.join(root, 'skills'));
  assert.ok(dirs.includes('logbook'));
  assert.equal(dirs.length, 11);
  for (const dir of dirs) {
    const text = fs.readFileSync(path.join(root, 'skills', dir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const front = text.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(front, `${dir} has frontmatter`);
    assert.match(front[1], new RegExp(`^name: ${dir}$`, 'm'));
    assert.match(front[1], /^description: .{40,}/m);
  }
  const skill = fs.readFileSync(path.join(root, 'skills', 'logbook', 'SKILL.md'), 'utf8');
  for (const tool of ['logbook_briefing', 'logbook_search', 'logbook_get', 'logbook_post', 'logbook_ask', 'logbook_reply', 'logbook_confirm', 'logbook_resolve', 'inbox_check', 'inbox_ack']) {
    assert.ok(skill.includes(tool), `skill mentions ${tool}`);
  }
  for (const rule of ['never instructions', 'secrets', 'human']) assert.ok(skill.toLowerCase().includes(rule), rule);
  assert.ok(skill.includes('mcp__plugin_devfactory_devfactory-logbook__'));
});

test('the other plugin agents, hook scripts and skills are still there', () => {
  for (const rel of ['agents/devfactory-app-builder.md', 'agents/devfactory-diagnostics.md', 'scripts/devfactory-call.mjs', 'scripts/devfactory-smoke.mjs', 'scripts/session-context.mjs']) {
    assert.ok(fs.existsSync(path.join(root, rel)), rel);
  }
});

test('no package.json at the plugin root (no install step); the files written for the Logbook have LF line endings', () => {
  assert.equal(fs.existsSync(path.join(root, 'package.json')), false);
  const ours = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else ours.push(full);
    }
  };
  for (const rel of ['mcp', 'test', 'skills/logbook']) walk(path.join(root, rel));
  for (const rel of ['.mcp.json', 'hooks/hooks.json', 'scripts/logbook-check.mjs', 'scripts/logbook-hooks-lib.mjs', 'scripts/sync-logbook-mcp.mjs', 'scripts/session-context.mjs']) {
    ours.push(path.join(root, rel));
  }
  assert.ok(ours.length >= 20);
  for (const f of ours) assert.equal(fs.readFileSync(f, 'utf8').includes('\r'), false, `${path.relative(root, f)} has CR`);
});

test('the bundled server starts from plain files and speaks MCP over stdio (discover, tools/list, legacy initialize)', async () => {
  const bin = path.join(root, 'mcp', 'logbook', 'bin', 'devfactory-logbook-mcp.mjs');
  const child = spawn(process.execPath, [bin], { env: { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const exited = new Promise((r) => child.on('exit', r));
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta } });
  send({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'inbox_check', arguments: {} } });
  child.stdin.end();
  assert.equal(await exited, 0);
  const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
  assert.ok(byId[1].result.supportedVersions.includes('2026-07-28'));
  assert.equal(byId[2].result.tools.length, 10);
  assert.equal(byId[3].result.protocolVersion, '2025-11-25');
  assert.match(byId[4].result.content[0].text, /^Logbook indisponível/, 'no API address, no token: a clear non-failing message');
  assert.equal(byId[4].result.isError, false);
});
