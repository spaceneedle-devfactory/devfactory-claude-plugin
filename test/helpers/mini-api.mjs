// Tiny fake of the two Logbook routes the hooks call (contract v1: routes 10 summary and 11 briefing).
// Listens on 127.0.0.1, first free port in 5800..5849.
import http from 'node:http';

export const TOKEN = 'tok-test-0000000000000000';

export async function startMiniApi() {
  const state = { requests: [], inbox: [], briefing: null, delayMs: 0, status: 200 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const route = url.pathname.replace(/^\/apis/, '');
    state.requests.push({ method: req.method, path: route, query: Object.fromEntries(url.searchParams), authorized: req.headers.authorization === `Bearer ${TOKEN}` });
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/problem+json' });
      return res.end(JSON.stringify({ type: 'https://devfactory.dev/problems/unauthorized', title: 'unauthorized', status: 401, detail: 'Token inválido.' }));
    }
    if (state.status !== 200) {
      res.writeHead(state.status, { 'content-type': 'application/problem+json' });
      return res.end(JSON.stringify({ type: 'https://devfactory.dev/problems/boom', title: 'boom', status: state.status, detail: 'falha' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (route === '/me/inbox/summary') {
      const unread = state.inbox.filter((i) => !i.read_at);
      return res.end(JSON.stringify({ data: { unread: unread.length, latest: state.inbox.slice(-10) } }));
    }
    if (route === '/me/logbook/briefing') {
      return res.end(JSON.stringify({ data: state.briefing || { safety: '', unread_count: 0, inbox: [], pinned: [], recent: [], open_questions_for_me: [] } }));
    }
    res.writeHead(404, { 'content-type': 'application/problem+json' });
    return res.end(JSON.stringify({ type: 'https://devfactory.dev/problems/not-found', title: 'nf', status: 404, detail: 'x' }));
  });
  let port = 5800 + Math.floor(Math.random() * 50);
  let listening = false;
  for (let tries = 0; tries < 50 && !listening; tries += 1) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
      });
      listening = true;
    } catch {
      port = port >= 5849 ? 5800 : port + 1;
    }
  }
  if (!listening) throw new Error('no free port in 5800-5849');
  return {
    state,
    url: `http://127.0.0.1:${port}/apis`,
    item: (n, extra = {}) => ({
      id: `inb_${String(n).padStart(8, '0')}`, kind: 'mention', level: 'medium', title: `Item ${n}: Ana perguntou a você em jornada`,
      message: `Mensagem ${n}`, project_id: 'jornada', entry_id: `lbk_${String(n).padStart(8, '0')}`, thread_id: null,
      actor: { email: 'ana@empresa.com', name: 'Ana', via: 'human', agent: null }, created_at: '2026-12-06T14:00:00Z', read_at: null, ...extra,
    }),
    async close() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}
