// HTTP client of the Logbook API (contract v1: control plane public API, `{data, meta}` envelope, problem+json).
// The only network destination is DEVFACTORY_API_URL (or DEVFACTORY_URL + /apis, as the workspace CLI does).
// 401 triggers one token refresh and one retry; 429 reports when to retry; network failures never throw
// anything but ApiError / UnavailableError, so a tool call can always answer.

import { SERVER_NAME, SERVER_VERSION } from './info.mjs';
import { sanitizeLine } from './safety.mjs';
import { UNAVAILABLE_NO_LOGIN } from './auth.mjs';

const MAX_RESPONSE_CHARS = 2_000_000;

/** The user is not signed in / the API is not configured: tools answer a normal (non-error) message. */
export class UnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnavailableError';
  }
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

export class ApiError extends Error {
  /**
   * @param {{status?: number, code?: string, detail?: string, kind?: 'http'|'network'|'timeout'|'invalid', retryAfterSec?: number|null}} info
   */
  constructor({ status = 0, code = '', detail = '', kind = 'http', retryAfterSec = null } = {}) {
    super(`${kind}:${status}:${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.kind = kind;
    this.retryAfterSec = retryAfterSec;
  }
}

function isLoopbackHost(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

/** The API base URL from the environment, validated; throws UnavailableError otherwise. */
export function apiBaseUrl(env) {
  let raw = (env.DEVFACTORY_API_URL || '').trim();
  if (!raw) {
    const root = (env.DEVFACTORY_URL || '').trim().replace(/\/+$/, '');
    if (root) raw = `${root}/apis`;
  }
  if (!raw) {
    throw new UnavailableError(
      'Logbook indisponível: o endereço da API do Dev Factory não está definido (DEVFACTORY_API_URL, por exemplo https://<plataforma>/apis).',
    );
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UnavailableError('Logbook indisponível: DEVFACTORY_API_URL não é uma URL válida.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (isLoopbackHost(url.hostname) || env.DEVFACTORY_ALLOW_INSECURE_HTTP === '1'))) {
    throw new UnavailableError(
      'Logbook indisponível: DEVFACTORY_API_URL precisa usar https (o token de acesso não é enviado por http).',
    );
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

function parseRetryAfter(header, nowMs = Date.now()) {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const when = Date.parse(header);
  if (Number.isFinite(when)) return Math.max(0, Math.ceil((when - nowMs) / 1000));
  return null;
}

function problemCode(type) {
  if (typeof type !== 'string' || !type) return '';
  const tail = type.split('/').filter(Boolean).pop() || '';
  return /^[a-z0-9-]{1,64}$/i.test(tail) ? tail.toLowerCase() : '';
}

export function createApi({ env = process.env, tokens, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  async function once(token, method, url, body, signal) {
    const headers = {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      'user-agent': `${SERVER_NAME}/${SERVER_VERSION}`,
    };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let res;
    let text;
    try {
      res = await fetchImpl(url, { method, headers, body: payload, signal: combined, redirect: 'error' });
      text = await res.text();
    } catch (e) {
      if (signal && signal.aborted) throw new CancelledError();
      if (timeoutSignal.aborted) throw new ApiError({ kind: 'timeout' });
      throw new ApiError({ kind: 'network' });
    }
    if (text.length > MAX_RESPONSE_CHARS) throw new ApiError({ status: res.status, kind: 'invalid', detail: 'resposta grande demais' });
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (res.status >= 200 && res.status < 300) {
      if (res.status !== 204 && text && json === null) throw new ApiError({ status: res.status, kind: 'invalid' });
      return { status: res.status, data: json && 'data' in json ? json.data : json, meta: (json && json.meta) || {} };
    }
    throw new ApiError({
      status: res.status,
      code: problemCode(json && json.type),
      detail: sanitizeLine((json && (json.detail || json.title)) || '', 400),
      retryAfterSec: res.status === 429 ? parseRetryAfter(res.headers.get('retry-after')) : null,
    });
  }

  /**
   * @param {string} method
   * @param {string} pathname  e.g. "/logbook/entries"
   * @param {{query?: Record<string, unknown>, body?: unknown, signal?: AbortSignal}} [opts]
   */
  async function request(method, pathname, { query, body, signal } = {}) {
    const base = apiBaseUrl(env);
    let token = await tokens.get();
    if (!token) throw new UnavailableError(UNAVAILABLE_NO_LOGIN);
    const url = new URL(`${base}${pathname}`);
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
    try {
      return await once(token, method, url.toString(), body, signal);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && tokens.canRefresh()) {
        token = await tokens.get({ force: true });
        if (!token) throw new UnavailableError(UNAVAILABLE_NO_LOGIN);
        return once(token, method, url.toString(), body, signal);
      }
      throw e;
    }
  }

  return {
    request,
    get: (p, opts) => request('GET', p, opts),
    post: (p, body, opts) => request('POST', p, { ...(opts || {}), body: body === undefined ? {} : body }),
  };
}

/** Short Portuguese message for an ApiError (what the agent sees). */
export function describeApiError(err) {
  if (!(err instanceof ApiError)) return 'Erro inesperado ao falar com o Logbook.';
  const detail = err.detail ? ` ${err.detail}` : '';
  switch (err.kind) {
    case 'network':
      return 'Não consegui falar com o Logbook (falha de rede). Nada foi alterado; tente de novo em instantes.';
    case 'timeout':
      return 'O Logbook demorou demais para responder. Tente de novo em instantes.';
    case 'invalid':
      return 'O Logbook respondeu algo que não consegui interpretar. Tente de novo; se persistir, avise quem administra a plataforma.';
    default:
      break;
  }
  switch (err.status) {
    case 400:
    case 422:
      if (err.code === 'secret-detected') {
        return `A API recusou o texto porque parece conter segredo.${detail} Remova o valor e descreva sem ele (cite só o nome da variável ou do cofre).`;
      }
      return `Requisição recusada pelo Logbook.${detail}`.trim();
    case 401:
      return 'O Dev Factory recusou o acesso (token inválido ou expirado). Entre novamente no Dev Factory e tente de novo.';
    case 403:
      return `Sem permissão para esta ação no Logbook.${detail}`.trim();
    case 404:
      return 'Não encontrado: o item não existe, você não tem acesso ao projeto ou o Logbook está desligado nesta instalação.';
    case 409:
      if (err.code === 'own-entry') return 'Você não pode confirmar a sua própria entrada.';
      return `Conflito no Logbook.${detail}`.trim();
    case 429: {
      const s = err.retryAfterSec;
      const when = s === null ? 'daqui a alguns minutos' : s < 90 ? `em ${s} s` : `em cerca de ${Math.ceil(s / 60)} min`;
      return `Limite de escritas no Logbook atingido. Tente de novo ${when}. Junte o que for possível em uma única entrada.`;
    }
    default:
      if (err.status >= 500) return `O Logbook respondeu com erro do servidor (HTTP ${err.status}). Tente de novo em instantes.`;
      return `O Logbook respondeu HTTP ${err.status}.${detail}`.trim();
  }
}
