// Logic shared by the two Logbook hooks of the plugin:
//   - SessionStart (scripts/session-context.mjs): a short briefing from route 11 of the Logbook contract.
//   - UserPromptSubmit (scripts/logbook-check.mjs): a throttled inbox check; adds a note only for NEW items.
// Everything here is silent on failure: no token, API unreachable, slow network -> empty output, exit 0.
// The API client, token handling and safe wrapping come from the bundled MCP server (mcp/logbook/src).
'use strict';

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from '../mcp/logbook/src/runtime.mjs';
import { UnavailableError } from '../mcp/logbook/src/api.mjs';
import { renderBriefing, renderInboxList } from '../mcp/logbook/src/format.mjs';
import { composeUntrusted, sanitizeLine, SAFETY_SENTENCE } from '../mcp/logbook/src/safety.mjs';
import { inferFromFolder } from '../mcp/logbook/src/context.mjs';

export const DEFAULT_CHECK_MINUTES = 10;
export const SESSION_TIMEOUT_MS = 4000;
export const CHECK_TIMEOUT_MS = 3000;
export const NOTE_MAX_CHARS = 4000; // Claude Code caps a hook's context at 10,000 characters; stay far below
export const MAX_ITEMS_IN_NOTE = 5;
const STATE_FILE = 'logbook-hook-state.json';
const ANNOUNCED_MAX = 200;
const ANNOUNCED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

// ---------- throttle ----------

/** Minutes between inbox checks from env DEVFACTORY_LOGBOOK_CHECK_MINUTES: a number >= 0 (0 = every prompt) or "off" (null). */
export function parseCheckMinutes(env) {
  const raw = String(env.DEVFACTORY_LOGBOOK_CHECK_MINUTES ?? '').trim().toLowerCase();
  if (raw === '') return DEFAULT_CHECK_MINUTES;
  if (raw === 'off' || raw === 'never' || raw === 'false') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CHECK_MINUTES;
}

/** True when a new check is due. A clock that went backwards counts as due. */
export function shouldCheck(state, nowMs, minutes) {
  if (minutes === null) return false;
  if (minutes === 0) return true;
  const last = Number(state && state.last_check_ms);
  if (!Number.isFinite(last) || last <= 0 || last > nowMs) return true;
  return nowMs - last >= minutes * 60 * 1000;
}

// ---------- state (no secrets: timestamps and item ids only) ----------

/** Plugin data directory (documented env CLAUDE_PLUGIN_DATA) or ~/.devfactory. */
export function stateDir(env) {
  const data = (env.CLAUDE_PLUGIN_DATA || '').trim();
  if (data) return data;
  const home = (env.DEVFACTORY_HOME || env.HOME || env.USERPROFILE || os.homedir() || '').trim();
  return path.join(home, '.devfactory');
}

export function loadState(dir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dir, STATE_FILE), 'utf8'));
    return {
      last_check_ms: Number(parsed.last_check_ms) || 0,
      announced: parsed && typeof parsed.announced === 'object' && parsed.announced ? parsed.announced : {},
    };
  } catch {
    return { last_check_ms: 0, announced: {} };
  }
}

export function saveState(dir, state, nowMs = Date.now()) {
  try {
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, STATE_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(prune(state, nowMs), null, 2)}\n`, 'utf8');
    renameSync(tmp, target);
    return true;
  } catch {
    return false; // read-only home, full disk...: the hook stays silent
  }
}

function prune(state, nowMs) {
  const entries = Object.entries(state.announced || {})
    .filter(([, at]) => Number.isFinite(at) && nowMs - at < ANNOUNCED_MAX_AGE_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, ANNOUNCED_MAX);
  return { last_check_ms: state.last_check_ms, announced: Object.fromEntries(entries) };
}

// ---------- formatting ----------

/** Unread items not announced yet, newest information first as the API sent them. */
export function pickNewItems(items, announced) {
  const seen = announced || {};
  return (Array.isArray(items) ? items : []).filter((it) => it && typeof it.id === 'string' && !it.read_at && !(it.id in seen));
}

/**
 * The context note of the periodic check. Facts first, then the third-party items inside the delimited block.
 * Never longer than `maxChars`: it drops items from the end until it fits.
 */
export function formatCheckNote(newItems, totalUnread, { maxChars = NOTE_MAX_CHARS, nonce } = {}) {
  const all = newItems.slice(0, MAX_ITEMS_IN_NOTE);
  for (let n = all.length; n >= 1; n -= 1) {
    const shown = all.slice(0, n);
    const more = newItems.length - n;
    const header =
      `[devfactory-logbook] A caixa de entrada do Logbook do usuário tem ${newItems.length} item(ns) novo(s) que ainda não foram mencionados` +
      `${Number.isFinite(totalUnread) ? ` (${totalUnread} não lidos no total)` : ''}. O usuário ainda não foi avisado.`;
    const footer =
      `${more > 0 ? `Mais ${more} item(ns) não listado(s) aqui; inbox_check mostra todos. ` : ''}` +
      'Uma forma de avisar: uma frase curta com o assunto, por exemplo "há um aviso novo: <título>; quer que eu veja?". ' +
      'Abrir o item (inbox_check, logbook_get) só se o usuário quiser; depois de ele ver, inbox_ack marca como lido.';
    const text = composeUntrusted({ header, untrusted: renderInboxList(shown, { messageMax: 120 }), footer, ...(nonce ? { nonce } : {}) });
    if (text.length <= maxChars || n === 1) return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
  }
  return '';
}

/** The compact SessionStart briefing note. Empty string when the Logbook has nothing to show. */
export function formatBriefingNote(data, { project, repo, maxChars = NOTE_MAX_CHARS, nonce } = {}) {
  const where = project ? `projeto ${sanitizeLine(project, 80)}${repo ? `, repo ${sanitizeLine(repo, 80)}` : ''}` : 'contexto global (pasta fora de ~/projects/<projeto>/<repo>)';
  const r = renderBriefing(data, { compact: true, scopeText: '' });
  if (r.empty && r.unread === 0) return '';
  const header = `[devfactory-logbook] Briefing do Logbook (${where}). Não lidos na caixa de entrada: ${r.unread}.`;
  const footer = 'Ferramentas MCP: logbook_search (antes de investigar), logbook_post, logbook_ask, inbox_check (no começo de cada tarefa e após passos longos). Detalhes na skill logbook.';
  const safety = typeof data.safety === 'string' && data.safety.trim() ? data.safety : SAFETY_SENTENCE;
  const text = composeUntrusted({ safety, header, untrusted: r.untrusted || '(sem entradas para mostrar)', footer, ...(nonce ? { nonce } : {}) });
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

// ---------- running ----------

function hookRuntime(env, fetchImpl, timeoutMs) {
  // `devfactory token` must not hold a hook for long.
  const hookEnv = { ...env, DEVFACTORY_CLI_TIMEOUT_MS: String(Math.max(500, timeoutMs - 500)) };
  return createRuntime({ env: hookEnv, timeoutMs, ...(fetchImpl ? { fetchImpl } : {}) });
}

function apiConfigured(env) {
  return Boolean((env.DEVFACTORY_API_URL || '').trim() || (env.DEVFACTORY_URL || '').trim());
}

/**
 * UserPromptSubmit: check the inbox at most every N minutes; return a context note only when something is new.
 * Returns {output: string, reason: string}. Never throws.
 */
export async function runInboxCheck({ env = process.env, now = () => Date.now(), fetchImpl, dir = stateDir(env), timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  try {
    const minutes = parseCheckMinutes(env);
    if (minutes === null) return { output: '', reason: 'disabled' };
    if (!apiConfigured(env)) return { output: '', reason: 'no-api' };
    const state = loadState(dir);
    const t = now();
    if (!shouldCheck(state, t, minutes)) return { output: '', reason: 'throttled' };
    // Record the attempt first: parallel prompts, slow networks and failures all back off the same way.
    state.last_check_ms = t;
    // Without a writable state file the throttle and the "never repeat" rule cannot hold: stay silent.
    if (!saveState(dir, state, t)) return { output: '', reason: 'no-state' };

    const rt = hookRuntime(env, fetchImpl, timeoutMs);
    const res = await rt.api.get('/me/inbox/summary');
    const data = res.data || {};
    const fresh = pickNewItems(data.latest, state.announced);
    if (fresh.length === 0) return { output: '', reason: 'nothing-new' };
    const note = formatCheckNote(fresh, Number(data.unread));
    for (const it of fresh.slice(0, MAX_ITEMS_IN_NOTE)) state.announced[it.id] = t;
    // Items beyond the note are announced as a count; mark them too so they do not come back one by one.
    for (const it of fresh.slice(MAX_ITEMS_IN_NOTE)) state.announced[it.id] = t;
    saveState(dir, state, t);
    return { output: rt.tokens.redact(note), reason: 'announced' };
  } catch (e) {
    return { output: '', reason: e instanceof UnavailableError ? 'unavailable' : 'error' };
  }
}

/**
 * SessionStart: the compact briefing for the folder's project/repo. Returns {output, reason}. Never throws.
 * `folders` are tried in order for the ~/projects/<project>/<repo> convention.
 */
export async function runSessionBriefing({ env = process.env, now = () => Date.now(), fetchImpl, folders = [], dir = stateDir(env), timeoutMs = SESSION_TIMEOUT_MS } = {}) {
  try {
    if (env.DEVFACTORY_LOGBOOK_BRIEFING === 'off') return { output: '', reason: 'disabled' };
    if (!apiConfigured(env)) return { output: '', reason: 'no-api' };
    let project = (env.DEVFACTORY_PROJECT_ID || '').trim() || null;
    let repo = (env.DEVFACTORY_REPO || '').trim() || null;
    if (!project || !repo) {
      for (const folder of folders) {
        const inferred = inferFromFolder(folder, env);
        if (!inferred.project) continue;
        if (!project) {
          project = inferred.project;
          repo = repo || inferred.repo;
        } else if (!repo && project === inferred.project) {
          repo = inferred.repo;
        }
        break;
      }
    }
    const rt = hookRuntime(env, fetchImpl, timeoutMs);
    const res = await rt.api.get('/me/logbook/briefing', { query: { project_id: project, repo, top: 4 } });
    const data = res.data || {};
    const output = formatBriefingNote(data, { project, repo });
    if (output) {
      // What the briefing showed counts as announced, and the inbox was just looked at.
      const state = loadState(dir);
      const t = now();
      state.last_check_ms = t;
      for (const id of renderBriefing(data, { compact: true }).inboxIds) state.announced[id] = t;
      saveState(dir, state, t);
    }
    return { output: rt.tokens.redact(output), reason: output ? 'briefing' : 'empty' };
  } catch (e) {
    return { output: '', reason: e instanceof UnavailableError ? 'unavailable' : 'error' };
  }
}

/** Run `work()` but give up (empty string) after `ms`: a slow network never delays the session. */
export async function withDeadline(work, ms) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ output: '', reason: 'deadline' }), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } catch {
    return { output: '', reason: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/** The hook's stdin JSON (documented fields such as cwd, session_id, prompt). Empty object on TTY, timeout or garbage. */
export function readStdinJson(timeoutMs = 300, input = process.stdin) {
  return new Promise((resolve) => {
    if (!input || input.isTTY) return resolve({});
    let data = '';
    const done = () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(data);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    };
    const timer = setTimeout(() => {
      input.removeAllListeners('data');
      input.removeAllListeners('end');
      resolve({});
    }, timeoutMs);
    input.setEncoding('utf8');
    input.on('data', (c) => {
      data += c;
      if (data.length > 1_000_000) done();
    });
    input.on('end', done);
    input.on('error', () => resolve({}));
  });
}
