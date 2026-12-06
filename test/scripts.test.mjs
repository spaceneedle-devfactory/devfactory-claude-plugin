// The hook scripts as Claude Code runs them: a child process, stdin JSON, stdout as context, always exit 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMiniApi, TOKEN } from './helpers/mini-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION = path.join(root, 'scripts', 'session-context.mjs');
const CHECK = path.join(root, 'scripts', 'logbook-check.mjs');

function cleanEnv(extra = {}) {
  const base = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'ComSpec', 'PATHEXT']) {
    if (process.env[key] !== undefined) base[key] = process.env[key];
  }
  return { ...base, ...extra };
}

function runScript(script, { env = {}, cwd = root, stdin = '{}' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script], { env: cleanEnv(env), cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.end(stdin);
  });
}

function tempDirs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-scr-'));
  const home = path.join(dir, 'home');
  const data = path.join(dir, 'data');
  fs.mkdirSync(home, { recursive: true });
  return { dir, home, data, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('session-context: a folder that is not connected and has no Logbook access prints nothing', async () => {
  const t = tempDirs();
  try {
    const r = await runScript(SESSION, { cwd: t.dir, env: { CLAUDE_PROJECT_DIR: t.dir, HOME: t.home } });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  } finally {
    t.cleanup();
  }
});

test('session-context: connected-folder context is unchanged', async () => {
  const t = tempDirs();
  try {
    fs.writeFileSync(path.join(t.dir, 'devfactory-df.config.json'), JSON.stringify({ projectId: 'jornada', environmentId: 'qa' }));
    fs.writeFileSync(path.join(t.dir, '.env'), 'DEVFACTORY_PROJECT_KEY=pk_live_x\n');
    const r = await runScript(SESSION, { cwd: t.dir, env: { CLAUDE_PROJECT_DIR: t.dir, HOME: t.home } });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^\[devfactory\] This folder is connected to Dev Factory project "jornada" \(env: qa\)\./);
    assert.match(r.stdout, /Project key in \.env: present\./);
    assert.match(r.stdout, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/devfactory-call\.mjs" \(calls\)/);
    assert.match(r.stdout, /you do everything else and prove it by API with real responses\.\n$/);
    assert.equal(r.stdout.includes('[devfactory-logbook]'), false, 'no Logbook note without token and API');

    fs.writeFileSync(path.join(t.dir, 'devfactory-df.config.json'), '{broken');
    const bad = await runScript(SESSION, { cwd: t.dir, env: { CLAUDE_PROJECT_DIR: t.dir, HOME: t.home } });
    assert.equal(bad.stdout.trim(), '[devfactory] devfactory-df.config.json exists but is invalid JSON — re-run /devfactory:connect before any Dev Factory work.');
    assert.equal(bad.code, 0);
  } finally {
    t.cleanup();
  }
});

test('session-context: adds the Logbook briefing after the connected-folder context', async () => {
  const api = await startMiniApi();
  const t = tempDirs();
  try {
    const repo = path.join(t.home, 'projects', 'jornada', 'jornada-api');
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, 'devfactory-df.config.json'), JSON.stringify({ projectId: 'jornada' }));
    api.state.briefing = {
      safety: '', unread_count: 1, inbox: [api.item(1)], pinned: [], recent: [], open_questions_for_me: [],
    };
    const env = { DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN, HOME: t.home, DEVFACTORY_HOME: t.home, CLAUDE_PROJECT_DIR: repo, CLAUDE_PLUGIN_DATA: t.data };
    const r = await runScript(SESSION, { cwd: repo, env, stdin: JSON.stringify({ cwd: repo, hook_event_name: 'SessionStart', source: 'startup' }) });
    assert.equal(r.code, 0);
    assert.ok(r.stdout.indexOf('[devfactory] This folder is connected') < r.stdout.indexOf('[devfactory-logbook] Briefing do Logbook'));
    assert.match(r.stdout, /projeto jornada, repo jornada-api/);
    assert.match(r.stdout, /Item 1: Ana perguntou a você em jornada/);
    assert.equal(r.stdout.includes(TOKEN), false);
    assert.ok(r.stdout.length < 10000, 'inside the 10,000 characters Claude Code accepts from a hook');
    assert.ok(fs.existsSync(path.join(t.data, 'logbook-hook-state.json')), 'state goes to CLAUDE_PLUGIN_DATA');
    assert.equal(r.stderr, '');
  } finally {
    await api.close();
    t.cleanup();
  }
});

test('session-context: a slow or dead API never delays the session beyond the hard deadline, and the old context still prints', async () => {
  const api = await startMiniApi();
  const t = tempDirs();
  try {
    fs.writeFileSync(path.join(t.dir, 'devfactory-df.config.json'), JSON.stringify({ projectId: 'jornada' }));
    api.state.delayMs = 6000;
    const env = { DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN, HOME: t.home, CLAUDE_PROJECT_DIR: t.dir, CLAUDE_PLUGIN_DATA: t.data, DEVFACTORY_LOGBOOK_HOOK_TIMEOUT_MS: '700' };
    const slow = await runScript(SESSION, { cwd: t.dir, env });
    assert.equal(slow.code, 0);
    assert.ok(slow.ms < 3500, `took ${slow.ms} ms`);
    assert.match(slow.stdout, /This folder is connected to Dev Factory project "jornada"/);
    assert.equal(slow.stdout.includes('[devfactory-logbook]'), false);

    const dead = await runScript(SESSION, { cwd: t.dir, env: { ...env, DEVFACTORY_API_URL: 'http://127.0.0.1:5849/apis' } });
    assert.equal(dead.code, 0);
    assert.match(dead.stdout, /This folder is connected/);
  } finally {
    await api.close();
    t.cleanup();
  }
});

test('logbook-check: silent without API or token, announces a new item once, throttles, exit 0 always', async () => {
  const api = await startMiniApi();
  const t = tempDirs();
  try {
    const base = { HOME: t.home, CLAUDE_PLUGIN_DATA: t.data };
    const none = await runScript(CHECK, { env: base, stdin: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'olá' }) });
    assert.deepEqual([none.code, none.stdout, none.stderr], [0, '', '']);

    const noToken = await runScript(CHECK, { env: { HOME: t.home, CLAUDE_PLUGIN_DATA: path.join(t.dir, 'data-no-token'), DEVFACTORY_API_URL: api.url, DEVFACTORY_CLI: path.join(t.dir, 'missing.mjs') } });
    assert.deepEqual([noToken.code, noToken.stdout], [0, '']);

    api.state.inbox.push(api.item(1));
    const env = { ...base, DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN };
    const first = await runScript(CHECK, { env, stdin: JSON.stringify({ prompt: 'segredo do usuário no prompt' }) });
    assert.equal(first.code, 0);
    assert.match(first.stdout, /\[devfactory-logbook\] A caixa de entrada do Logbook do usuário tem 1 item\(ns\) novo\(s\)/);
    assert.match(first.stdout, /há um aviso novo/);
    assert.equal(first.stdout.includes('segredo do usuário'), false, 'the prompt is never used or echoed');
    const stateRaw = fs.readFileSync(path.join(t.data, 'logbook-hook-state.json'), 'utf8');
    assert.equal(stateRaw.includes('segredo'), false);
    assert.equal(stateRaw.includes(TOKEN), false);

    const calls = api.state.requests.length;
    const second = await runScript(CHECK, { env });
    assert.deepEqual([second.code, second.stdout], [0, ''], 'throttled');
    assert.equal(api.state.requests.length, calls, 'no network inside the window');

    // window of 0 minutes: checks again but the item was announced, so still nothing
    const again = await runScript(CHECK, { env: { ...env, DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0' } });
    assert.deepEqual([again.code, again.stdout], [0, '']);
    api.state.inbox.push(api.item(2));
    const next = await runScript(CHECK, { env: { ...env, DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0' } });
    assert.match(next.stdout, /Item 2:/);
    assert.equal(next.stdout.includes('Item 1:'), false);
  } finally {
    await api.close();
    t.cleanup();
  }
});

test('logbook-check: slow API is cut at the deadline, 5xx is silent', async () => {
  const api = await startMiniApi();
  const t = tempDirs();
  try {
    api.state.inbox.push(api.item(1));
    const env = { HOME: t.home, CLAUDE_PLUGIN_DATA: t.data, DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN, DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0', DEVFACTORY_LOGBOOK_HOOK_TIMEOUT_MS: '600' };
    api.state.delayMs = 5000;
    const slow = await runScript(CHECK, { env });
    assert.deepEqual([slow.code, slow.stdout], [0, '']);
    assert.ok(slow.ms < 3000, `took ${slow.ms} ms`);
    api.state.delayMs = 0;
    api.state.status = 500;
    const boom = await runScript(CHECK, { env });
    assert.deepEqual([boom.code, boom.stdout, boom.stderr], [0, '', '']);
  } finally {
    await api.close();
    t.cleanup();
  }
});
