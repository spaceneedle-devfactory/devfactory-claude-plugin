// Pure logic of the Logbook hooks (throttle, formatting, state, timeout behaviour) and their runners against a fake API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCheckMinutes, shouldCheck, pickNewItems, formatCheckNote, formatBriefingNote, loadState, saveState, stateDir,
  runInboxCheck, runSessionBriefing, withDeadline, readStdinJson, NOTE_MAX_CHARS,
} from '../scripts/logbook-hooks-lib.mjs';
import { startMiniApi, TOKEN } from './helpers/mini-api.mjs';

const MIN = 60 * 1000;

test('parseCheckMinutes: default 10, number, 0 = every prompt, off, garbage falls back', () => {
  assert.equal(parseCheckMinutes({}), 10);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: '' }), 10);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: '3' }), 3);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0.5' }), 0.5);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0' }), 0);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: 'off' }), null);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: 'OFF' }), null);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: 'abc' }), 10);
  assert.equal(parseCheckMinutes({ DEVFACTORY_LOGBOOK_CHECK_MINUTES: '-4' }), 10);
});

test('shouldCheck: throttle window, first run, clock going backwards, disabled, every prompt', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldCheck({}, now, 10), true, 'never checked');
  assert.equal(shouldCheck({ last_check_ms: now - 9 * MIN }, now, 10), false);
  assert.equal(shouldCheck({ last_check_ms: now - 10 * MIN }, now, 10), true, 'exactly N minutes');
  assert.equal(shouldCheck({ last_check_ms: now - 11 * MIN }, now, 10), true);
  assert.equal(shouldCheck({ last_check_ms: now + 5 * MIN }, now, 10), true, 'clock moved back');
  assert.equal(shouldCheck({ last_check_ms: now }, now, 0), true, '0 = every prompt');
  assert.equal(shouldCheck({}, now, null), false, 'off');
  assert.equal(shouldCheck({ last_check_ms: now - 61 * 1000 }, now, 1), true);
});

test('pickNewItems: only unread items that were not announced', () => {
  const items = [{ id: 'a' }, { id: 'b', read_at: '2026-12-06' }, { id: 'c' }, { nope: 1 }, null];
  assert.deepEqual(pickNewItems(items, { a: 1 }).map((i) => i.id), ['c']);
  assert.deepEqual(pickNewItems(items, {}).map((i) => i.id), ['a', 'c']);
  assert.deepEqual(pickNewItems(undefined, {}), []);
});

test('formatCheckNote: facts first, safety sentence, third-party block, bounded, never longer than the cap', () => {
  const mk = (n) => ({ id: `inb_${n}`, kind: 'mention', level: 'medium', title: `Aviso ${n} ${'x'.repeat(100)}`, message: 'm'.repeat(400), project_id: 'jornada', entry_id: `lbk_${n}`, created_at: '2026-12-06T14:00:00Z' });
  const note = formatCheckNote([mk(1), mk(2)], 2, { nonce: 'abc123' });
  assert.match(note, /^Aviso de segurança do Logbook/);
  assert.match(note, /2 item\(ns\) novo\(s\)/);
  assert.match(note, /<<<logbook-terceiros id=abc123/);
  assert.match(note, /há um aviso novo/);
  assert.match(note, /inbox_ack/);
  const many = Array.from({ length: 9 }, (_, i) => mk(i + 1));
  const big = formatCheckNote(many, 9);
  assert.ok(big.length <= NOTE_MAX_CHARS);
  assert.match(big, /Mais 4 item\(ns\) não listado\(s\)/);
  const tiny = formatCheckNote(many, 9, { maxChars: 900 });
  assert.ok(tiny.length <= 900);
  assert.ok(formatCheckNote([mk(1)], 1, { maxChars: 50 }).length <= 50);
});

test('formatBriefingNote: compact, scoped, empty when there is nothing', () => {
  assert.equal(formatBriefingNote({ unread_count: 0, inbox: [], pinned: [], recent: [], open_questions_for_me: [] }, { project: 'jornada' }), '');
  const data = {
    safety: 'Frase de segurança da API.', unread_count: 7,
    inbox: Array.from({ length: 7 }, (_, i) => ({ id: `inb_${i}`, kind: 'mention', title: `Item ${i}`, message: 'm' })),
    pinned: [{ id: 'lbk_1', scope: 'project', project_id: 'jornada', kind: 'decision', title: 'Usar SQS', body: 'b'.repeat(900), truncated: true, pinned: true, author: { email: 'a@b.co', name: 'A' } }],
    recent: [{ id: 'lbk_2', scope: 'global', kind: 'gotcha', title: 'Cuidado', body: 'x', author: { email: 'a@b.co' } }],
    open_questions_for_me: [],
  };
  const note = formatBriefingNote(data, { project: 'jornada', repo: 'jornada-api' });
  assert.ok(note.startsWith('Frase de segurança da API.'));
  assert.match(note, /Briefing do Logbook \(projeto jornada, repo jornada-api\)\. Não lidos na caixa de entrada: 7\./);
  assert.match(note, /Caixa de entrada \(5 de 7 não lidos\)/);
  assert.match(note, /Usar SQS/);
  assert.match(note, /truncado; leia o texto completo com logbook_get id=lbk_1/);
  assert.ok(note.length <= NOTE_MAX_CHARS);
  assert.match(formatBriefingNote(data, {}), /contexto global/);
});

test('state: round trip, atomic file, announced ids pruned, bad file tolerated, plugin data dir preferred', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-state-'));
  try {
    assert.deepEqual(loadState(dir), { last_check_ms: 0, announced: {} });
    const announced = {};
    for (let i = 0; i < 260; i += 1) announced[`inb_${i}`] = Date.now() - i;
    announced.old = Date.now() - 30 * 24 * 60 * 60 * 1000;
    assert.equal(saveState(dir, { last_check_ms: 123, announced }), true);
    const loaded = loadState(dir);
    assert.equal(loaded.last_check_ms, 123);
    assert.equal(Object.keys(loaded.announced).length, 200);
    assert.equal('old' in loaded.announced, false);
    assert.deepEqual(fs.readdirSync(dir), ['logbook-hook-state.json'], 'no temp file left behind');
    const raw = fs.readFileSync(path.join(dir, 'logbook-hook-state.json'), 'utf8');
    assert.equal(/token|bearer/i.test(raw), false, 'state holds timestamps and ids only');
    fs.writeFileSync(path.join(dir, 'logbook-hook-state.json'), '{broken');
    assert.deepEqual(loadState(dir), { last_check_ms: 0, announced: {} });
    assert.equal(stateDir({ CLAUDE_PLUGIN_DATA: '/data/x', HOME: '/h' }), '/data/x');
    assert.equal(stateDir({ HOME: '/h' }), path.join('/h', '.devfactory'));
    assert.equal(saveState('/proc/definitely/not/writable\0bad', { last_check_ms: 1, announced: {} }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runInboxCheck: announces new items once, throttles, and stays silent without token / API / on errors', async () => {
  const api = await startMiniApi();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-run-'));
  const env = { DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN };
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const run = (e = env) => runInboxCheck({ env: e, now, dir, timeoutMs: 2000 });
  try {
    // nothing new
    let r = await run();
    assert.deepEqual([r.output, r.reason], ['', 'nothing-new']);
    const requestsAfterFirst = api.state.requests.length;
    assert.equal(requestsAfterFirst, 1);

    // inside the window: no network at all, even with a new item waiting
    api.state.inbox.push(api.item(1));
    clock += 5 * MIN;
    r = await run();
    assert.deepEqual([r.output, r.reason], ['', 'throttled']);
    assert.equal(api.state.requests.length, requestsAfterFirst);

    // window passed: the new item is announced, with safety sentence and block
    clock += 6 * MIN;
    r = await run();
    assert.equal(r.reason, 'announced');
    assert.match(r.output, /^Aviso de segurança do Logbook/);
    assert.match(r.output, /1 item\(ns\) novo\(s\)/);
    assert.match(r.output, /Item 1: Ana perguntou a você em jornada/);
    assert.equal(r.output.includes(TOKEN), false);

    // later: the same item is never repeated; a new one is announced alone
    clock += 11 * MIN;
    r = await run();
    assert.deepEqual([r.output, r.reason], ['', 'nothing-new']);
    api.state.inbox.push(api.item(2));
    clock += 11 * MIN;
    r = await run();
    assert.equal(r.reason, 'announced');
    assert.match(r.output, /Item 2:/);
    assert.equal(r.output.includes('Item 1:'), false);

    // a read item is not announced
    api.state.inbox.push(api.item(3, { read_at: '2026-12-06T15:00:00Z' }));
    clock += 11 * MIN;
    assert.equal((await run()).reason, 'nothing-new');

    // disabled
    clock += 11 * MIN;
    assert.equal((await run({ ...env, DEVFACTORY_LOGBOOK_CHECK_MINUTES: 'off' })).reason, 'disabled');

    // 0 = every prompt
    api.state.inbox.push(api.item(4));
    assert.equal((await run({ ...env, DEVFACTORY_LOGBOOK_CHECK_MINUTES: '0' })).reason, 'announced');

    // no API address / no token / API errors: silent
    clock += 11 * MIN;
    assert.equal((await run({ DEVFACTORY_TOKEN: TOKEN })).reason, 'no-api');
    assert.equal((await run({ DEVFACTORY_API_URL: api.url, DEVFACTORY_CLI: path.join(dir, 'does-not-exist.mjs') })).reason, 'unavailable');
    clock += 11 * MIN;
    api.state.status = 503;
    api.state.inbox.push(api.item(5));
    const failed = await run();
    assert.deepEqual([failed.output, failed.reason], ['', 'error']);
    api.state.status = 200;
    clock += 1 * MIN; // the failed attempt also counted: back off like any other check
    assert.equal((await run()).reason, 'throttled');
    clock += 11 * MIN;
    assert.equal((await run()).reason, 'announced', 'the item that could not be fetched is announced later');
  } finally {
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runInboxCheck: network failure is silent; a slow API never delays the hook past its deadline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-net-'));
  const api = await startMiniApi();
  try {
    const dead = await runInboxCheck({ env: { DEVFACTORY_API_URL: 'http://127.0.0.1:5849/apis', DEVFACTORY_TOKEN: TOKEN }, dir, timeoutMs: 1500 });
    assert.deepEqual([dead.output, dead.reason], ['', 'error']);

    api.state.delayMs = 3000;
    api.state.inbox.push(api.item(1));
    const started = Date.now();
    const slow = await withDeadline(runInboxCheck({ env: { DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN }, dir, timeoutMs: 400 }), 900);
    const elapsed = Date.now() - started;
    assert.equal(slow.output, '');
    assert.ok(elapsed < 1500, `returned in ${elapsed} ms`);
    assert.equal((await withDeadline(new Promise(() => {}), 50)).reason, 'deadline');
    assert.equal((await withDeadline(Promise.reject(new Error('x')), 50)).reason, 'error');
  } finally {
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runSessionBriefing: project and repo from the folder convention, marks the inbox ids as announced', async () => {
  const api = await startMiniApi();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-brief-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lbk-home-'));
  const repo = path.join(home, 'projects', 'jornada', 'jornada-api');
  fs.mkdirSync(repo, { recursive: true });
  const env = { DEVFACTORY_API_URL: api.url, DEVFACTORY_TOKEN: TOKEN, DEVFACTORY_HOME: home, HOME: home };
  api.state.briefing = {
    safety: '', unread_count: 1, inbox: [api.item(7)],
    pinned: [{ id: 'lbk_9', scope: 'project', project_id: 'jornada', kind: 'decision', title: 'Usar SQS', body: 'x', pinned: true, author: { email: 'a@b.co' } }],
    recent: [], open_questions_for_me: [],
  };
  try {
    const r = await runSessionBriefing({ env, folders: [repo], dir, timeoutMs: 2000 });
    assert.equal(r.reason, 'briefing');
    assert.match(r.output, /^Aviso de segurança do Logbook/, 'fallback sentence when the API sends none');
    assert.match(r.output, /projeto jornada, repo jornada-api/);
    assert.match(r.output, /Usar SQS/);
    const q = api.state.requests[0].query;
    assert.equal(q.project_id, 'jornada');
    assert.equal(q.repo, 'jornada-api');
    const state = loadState(dir);
    assert.ok('inb_00000007' in state.announced, 'the briefing counts as announcing its inbox items');
    assert.ok(state.last_check_ms > 0, 'and as an inbox check');

    // outside the convention: global briefing, no project asked
    api.state.requests.length = 0;
    await runSessionBriefing({ env, folders: [os.tmpdir()], dir, timeoutMs: 2000 });
    assert.equal(api.state.requests[0].query.project_id, undefined);

    // switched off, nothing to show, no token
    assert.equal((await runSessionBriefing({ env: { ...env, DEVFACTORY_LOGBOOK_BRIEFING: 'off' }, folders: [repo], dir })).reason, 'disabled');
    api.state.briefing = null;
    assert.equal((await runSessionBriefing({ env, folders: [repo], dir, timeoutMs: 2000 })).reason, 'empty');
    assert.equal((await runSessionBriefing({ env: { DEVFACTORY_API_URL: api.url, DEVFACTORY_CLI: path.join(dir, 'nope.mjs') }, folders: [repo], dir })).reason, 'unavailable');
  } finally {
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('readStdinJson: parses, tolerates garbage and silence', async () => {
  const { PassThrough } = await import('node:stream');
  const ok = new PassThrough();
  const p1 = readStdinJson(500, ok);
  ok.end('{"cwd":"/x","session_id":"s"}');
  assert.deepEqual(await p1, { cwd: '/x', session_id: 's' });
  const bad = new PassThrough();
  const p2 = readStdinJson(500, bad);
  bad.end('not json');
  assert.deepEqual(await p2, {});
  const silent = new PassThrough();
  assert.deepEqual(await readStdinJson(80, silent), {});
  assert.deepEqual(await readStdinJson(80, { isTTY: true }), {});
});
