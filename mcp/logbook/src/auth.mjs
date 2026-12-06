// Where the user's Dev Factory access token comes from, in order:
//   1. env DEVFACTORY_TOKEN
//   2. the workspace CLI: `devfactory token` (env DEVFACTORY_CLI overrides the executable), cached in memory
//      until the JWT `exp` claim (minus a margin)
//   3. nothing: every tool answers a clear, non-failing "Logbook indisponível" message.
// The token lives in memory only: never written to disk, never logged, never part of any tool output.

import { execFile } from 'node:child_process';

const REFRESH_MARGIN_SECONDS = 60;
const DEFAULT_TTL_WITHOUT_EXP_MS = 5 * 60 * 1000;
const FAILURE_BACKOFF_MS = 20 * 1000;
const CLI_TIMEOUT_MS = 15 * 1000;

// Hooks that must never delay the session lower this (env DEVFACTORY_CLI_TIMEOUT_MS, clamped to 0.5s..60s).
function cliTimeoutMs(env) {
  const n = Number(env.DEVFACTORY_CLI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(60000, Math.max(500, n)) : CLI_TIMEOUT_MS;
}

export const UNAVAILABLE_NO_LOGIN =
  'Logbook indisponível: entre no Dev Factory. Dentro do workspace, saia e entre de novo pelo login; ' +
  'fora dele, defina DEVFACTORY_TOKEN com um token de acesso válido (ou instale o CLI `devfactory` e entre).';

/** Decode (NOT verify) the `exp` claim of a JWT. Epoch seconds or null. */
export function decodeJwtExp(token) {
  try {
    const parts = String(token).split('.');
    if (parts.length < 2) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

function looksLikeToken(value) {
  return typeof value === 'string' && value.length >= 16 && value.length <= 16384 && !/\s/.test(value);
}

/** Default way to run the CLI. Returns stdout (the token) or throws. No shell is involved except on Windows .cmd shims. */
export function defaultRunCli(env) {
  const configured = (env.DEVFACTORY_CLI || '').trim();
  const command = configured || 'devfactory';
  return new Promise((resolve, reject) => {
    const isScript = /\.(mjs|cjs|js)$/i.test(command);
    const file = isScript ? process.execPath : command;
    const args = isScript ? [command, 'token'] : ['token'];
    execFile(
      file,
      args,
      {
        env,
        timeout: cliTimeoutMs(env),
        windowsHide: true,
        maxBuffer: 256 * 1024,
        // `devfactory` may be a .cmd shim on Windows; the command and arguments are fixed, never user input.
        shell: process.platform === 'win32' && !isScript,
      },
      (err, stdout) => {
        if (err) return reject(new Error('cli_failed'));
        resolve(String(stdout));
      },
    );
  });
}

export function createTokenProvider({ env = process.env, runCli = defaultRunCli, now = () => Date.now() } = {}) {
  let cached = null; // { token, expiresAtMs }
  let failedUntil = 0;
  let inflight = null;
  const known = new Set(); // every token value seen, for redaction

  function envToken() {
    const t = (env.DEVFACTORY_TOKEN || '').trim();
    return t || null;
  }

  function remember(token) {
    if (token) known.add(token);
  }

  async function fromCli() {
    let out;
    try {
      out = await runCli(env);
    } catch {
      failedUntil = now() + FAILURE_BACKOFF_MS;
      return null;
    }
    const token = String(out).split(/\r?\n/).map((l) => l.trim()).find((l) => l) || '';
    if (!looksLikeToken(token)) {
      failedUntil = now() + FAILURE_BACKOFF_MS;
      return null;
    }
    const exp = decodeJwtExp(token);
    const expiresAtMs = exp !== null ? (exp - REFRESH_MARGIN_SECONDS) * 1000 : now() + DEFAULT_TTL_WITHOUT_EXP_MS;
    cached = { token, expiresAtMs };
    remember(token);
    return token;
  }

  return {
    /** "env", "cli" or null when no source is configured/usable right now. */
    sourceName() {
      if (envToken()) return 'env';
      return cached && cached.expiresAtMs > now() ? 'cli' : null;
    },
    /** A 401 is worth one refetch only when the token does not come from a fixed environment variable. */
    canRefresh() {
      return !envToken();
    },
    /** The token string, or null when the user is not signed in (callers answer "Logbook indisponível"). */
    async get({ force = false } = {}) {
      const fixed = envToken();
      if (fixed) {
        remember(fixed);
        return fixed;
      }
      if (!force && cached && cached.expiresAtMs > now()) return cached.token;
      if (!force && now() < failedUntil) return null;
      if (!inflight) {
        inflight = fromCli().finally(() => {
          inflight = null;
        });
      }
      return inflight;
    },
    /** Replace every token value that appeared so far by a marker. Defense in depth for any text leaving the process. */
    redact(text) {
      let s = String(text);
      for (const t of known) {
        if (t && s.includes(t)) s = s.split(t).join('[token]');
      }
      return s.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{20,}/gi, '$1 [token]');
    },
  };
}
