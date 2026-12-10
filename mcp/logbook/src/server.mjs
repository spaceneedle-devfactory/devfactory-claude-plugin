// Model Context Protocol server over stdio, tools only, ZERO dependencies.
//
// Specification: https://modelcontextprotocol.io/specification  (latest revision 2026-07-28).
//   - Framing: newline-delimited JSON-RPC 2.0 on stdin/stdout, stderr for logs only
//     (.../2026-07-28/basic/transports/stdio).
//   - Modern era (2026-07-28): no handshake; every request carries _meta["io.modelcontextprotocol/protocolVersion"]
//     and ["io.modelcontextprotocol/clientCapabilities"]; `server/discover` is implemented; results carry
//     `resultType: "complete"`; discover and tools/list carry `ttlMs` and `cacheScope`
//     (.../basic, .../basic/versioning, .../server/discover, .../server/tools, .../server/utilities/caching).
//   - Legacy era (2025-11-25 and earlier): `initialize` + `notifications/initialized` + `ping`
//     (https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle).
// The server is dual-era, as .../2026-07-28/basic/versioning#backward-compatibility-with-initialization-based-versions
// allows: the way the client opens (initialize, or _meta on the request) selects the era.
//
// Errors: JSON-RPC codes -32700, -32600, -32601, -32602, -32603; -32022 UnsupportedProtocolVersion with
// data {supported, requested}. Tool failures are tool execution errors (result.isError = true), unknown tools
// and malformed requests are protocol errors (-32602).

import {
  LEGACY_PROTOCOL_VERSIONS,
  MODERN_PROTOCOL_VERSION,
  SERVER_DESCRIPTION,
  SERVER_INSTRUCTIONS,
  SERVER_NAME,
  SERVER_TITLE,
  SERVER_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './info.mjs';
import { listedTools, runTool } from './tools.mjs';
import { CancelledError } from './api.mjs';
import { StringDecoder } from 'node:string_decoder';

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const TOOLS_TTL_MS = 5 * 60 * 1000;

const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unsupportedVersion: -32022,
};

const SERVER_INFO = { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION, description: SERVER_DESCRIPTION };
const CAPABILITIES = { tools: { listChanged: false } };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/**
 * Create the protocol handler. `runtime` is what the tools need (api, env, tokens, context()).
 * `send(message)` writes one JSON-RPC message to the peer.
 */
export function createServer({ runtime, send, log = () => {} }) {
  let legacy = null; // {version} once an `initialize` request arrived (legacy era, scoped to this process)
  const inflight = new Map(); // request id -> AbortController

  function result(id, value) {
    send({ jsonrpc: '2.0', id, result: value });
  }
  function error(id, code, message, data) {
    const e = { code, message };
    if (data !== undefined) e.data = data;
    send({ jsonrpc: '2.0', id: id === undefined ? null : id, error: e });
  }

  // Modern per-request metadata. Returns true when the request carries it (and validates it).
  function modernMeta(params) {
    const meta = isObject(params) && isObject(params._meta) ? params._meta : null;
    if (!meta || meta[META_VERSION] === undefined) return false;
    const version = meta[META_VERSION];
    if (typeof version !== 'string' || !version) throw new RpcError(ERR.invalidParams, `_meta["${META_VERSION}"] must be a non-empty string.`);
    if (version !== MODERN_PROTOCOL_VERSION) {
      throw new RpcError(ERR.unsupportedVersion, 'Unsupported protocol version', {
        supported: SUPPORTED_PROTOCOL_VERSIONS,
        requested: version,
      });
    }
    if (!isObject(meta[META_CAPABILITIES])) {
      throw new RpcError(ERR.invalidParams, `_meta["${META_CAPABILITIES}"] is required on every request of revision ${MODERN_PROTOCOL_VERSION}.`);
    }
    return true;
  }

  // Which era serves this request: 'modern' (per-request _meta) or 'legacy' (after initialize).
  function eraOf(params) {
    if (modernMeta(params)) return 'modern';
    if (legacy) return 'legacy';
    throw new RpcError(
      ERR.invalidParams,
      `Missing _meta["${META_VERSION}"] and _meta["${META_CAPABILITIES}"] (revision ${MODERN_PROTOCOL_VERSION}), and no initialize handshake was done (revision 2025-11-25 and earlier).`,
    );
  }

  const modernEnvelope = (value) => ({ resultType: 'complete', ...value, _meta: { [META_SERVER_INFO]: { name: SERVER_NAME, version: SERVER_VERSION }, ...(value._meta || {}) } });

  async function handleRequest(msg, controller) {
    const { method } = msg;
    const params = msg.params;
    switch (method) {
      case 'initialize': {
        if (!isObject(params) || typeof params.protocolVersion !== 'string') {
          throw new RpcError(ERR.invalidParams, 'initialize requires params.protocolVersion (string).');
        }
        const requested = params.protocolVersion;
        // Legacy negotiation: same version when supported, otherwise the latest legacy version we speak.
        const version = LEGACY_PROTOCOL_VERSIONS.includes(requested) ? requested : LEGACY_PROTOCOL_VERSIONS[0];
        legacy = { version };
        return {
          protocolVersion: version,
          capabilities: CAPABILITIES,
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        };
      }
      case 'ping':
        // `ping` exists in revisions up to 2025-11-25; answering it in any era is harmless.
        return {};
      case 'server/discover': {
        if (!modernMeta(params)) {
          throw new RpcError(ERR.invalidParams, `server/discover requires _meta["${META_VERSION}"] and _meta["${META_CAPABILITIES}"].`);
        }
        return modernEnvelope({
          supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
          capabilities: { tools: { listChanged: false } },
          instructions: SERVER_INSTRUCTIONS,
          ttlMs: TOOLS_TTL_MS,
          cacheScope: 'public',
          _meta: { [META_SERVER_INFO]: SERVER_INFO },
        });
      }
      case 'tools/list': {
        const era = eraOf(params);
        if (isObject(params) && params.cursor !== undefined && params.cursor !== null && params.cursor !== '') {
          throw new RpcError(ERR.invalidParams, 'Invalid cursor: this server returns every tool in one page.');
        }
        const tools = listedTools(runtime.env);
        return era === 'modern' ? modernEnvelope({ tools, ttlMs: TOOLS_TTL_MS, cacheScope: 'public' }) : { tools };
      }
      case 'tools/call': {
        const era = eraOf(params);
        if (!isObject(params) || typeof params.name !== 'string' || !params.name) {
          throw new RpcError(ERR.invalidParams, 'tools/call requires params.name (string).');
        }
        if (params.arguments !== undefined && !isObject(params.arguments)) {
          throw new RpcError(ERR.invalidParams, 'params.arguments must be an object.');
        }
        const out = await runTool(params.name, params.arguments, { ...runtime, signal: controller.signal });
        if (out === null) throw new RpcError(ERR.invalidParams, `Unknown tool: ${params.name.slice(0, 80)}`);
        const text = runtime.tokens && runtime.tokens.redact ? runtime.tokens.redact(out.text) : out.text;
        const body = { content: [{ type: 'text', text }], isError: out.isError === true };
        return era === 'modern' ? modernEnvelope(body) : body;
      }
      default:
        throw new RpcError(ERR.methodNotFound, `Method not found: ${String(method).slice(0, 80)}`);
    }
  }

  async function onRequest(msg) {
    const controller = new AbortController();
    const key = msg.id;
    inflight.set(key, controller);
    try {
      const value = await handleRequest(msg, controller);
      if (!controller.signal.aborted) result(msg.id, value);
    } catch (e) {
      if (controller.signal.aborted || e instanceof CancelledError) return; // cancelled: no further message
      if (e instanceof RpcError) error(msg.id, e.code, e.message, e.data);
      else {
        log(`internal error handling ${msg.method}`);
        error(msg.id, ERR.internal, 'Internal error');
      }
    } finally {
      inflight.delete(key);
    }
  }

  function onNotification(msg) {
    if (msg.method === 'notifications/cancelled' && isObject(msg.params)) {
      const controller = inflight.get(msg.params.requestId);
      if (controller) controller.abort();
    }
    // notifications/initialized and every other notification: nothing to do, never answered.
  }

  /** Handle one parsed JSON value. Returns a promise that settles when the message is fully handled. */
  function handleMessage(msg) {
    if (Array.isArray(msg)) {
      error(null, ERR.invalidRequest, 'Batch requests are not supported.');
      return Promise.resolve();
    }
    if (!isObject(msg) || msg.jsonrpc !== '2.0') {
      error(isObject(msg) ? msg.id : null, ERR.invalidRequest, 'Invalid JSON-RPC message.');
      return Promise.resolve();
    }
    if (typeof msg.method !== 'string') return Promise.resolve(); // a response from the client: we never send requests
    const hasId = msg.id !== undefined;
    if (!hasId) {
      onNotification(msg);
      return Promise.resolve();
    }
    if (msg.id === null || (typeof msg.id !== 'string' && typeof msg.id !== 'number')) {
      error(null, ERR.invalidRequest, 'Request id must be a string or an integer.');
      return Promise.resolve();
    }
    return onRequest(msg);
  }

  function handleLine(line) {
    const text = line.trim();
    if (!text) return Promise.resolve();
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      error(null, ERR.parse, 'Parse error');
      return Promise.resolve();
    }
    return handleMessage(msg);
  }

  return { handleLine, handleMessage };
}

/**
 * Read newline-delimited JSON-RPC from `input`, write responses to `output`, until `input` ends.
 * Resolves after every in-flight request has been answered (or `drainMs` passed).
 */
export function serveStdio({ runtime, input = process.stdin, output = process.stdout, errorOutput = process.stderr, drainMs = 3000 }) {
  const pending = new Set();
  const send = (message) => {
    output.write(`${JSON.stringify(message)}\n`);
  };
  const log = (text) => {
    if (process.env.DEVFACTORY_LOGBOOK_DEBUG === '1') errorOutput.write(`[devfactory-logbook] ${text}\n`);
  };
  const server = createServer({ runtime, send, log });
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let overflow = false;

  function dispatch(line) {
    const p = server.handleLine(line).catch(() => {}).finally(() => pending.delete(p));
    pending.add(p);
  }

  return new Promise((resolve) => {
    input.on('data', (chunk) => {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (overflow) {
          overflow = false; // the rest of an oversized line was dropped
          continue;
        }
        dispatch(line);
      }
      if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
        buffer = '';
        overflow = true;
        send({ jsonrpc: '2.0', id: null, error: { code: ERR.parse, message: 'Message too large' } });
      }
    });
    input.on('end', async () => {
      const tail = buffer + decoder.end();
      buffer = '';
      if (tail.trim() && !overflow) dispatch(tail);
      await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, drainMs).unref())]);
      resolve();
    });
    input.on('error', () => resolve());
  });
}
