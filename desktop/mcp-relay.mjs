import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

// A constant loopback MCP endpoint lets Codex keep a single session while
// every tool call still carries the NAS job identifier and device credential.
export async function createMcpRelay({ site, token, signal, fetchImpl = fetch }) {
  const secret = randomBytes(32).toString('base64url');
  const endpoint = new URL('mcp/desktop', site.replace(/\/+$/, '') + '/');
  let active = null;
  let closing = false;
  let closePromise;

  const server = createServer(async (req, res) => {
    function error(code, message) {
      if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: message }));
    }
    if (closing || signal?.aborted) return error(503, 'Connector closed');
    if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer ' + secret) return error(401, 'Unauthorized');
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
    const lease = active; // Never change the job association while the request is in flight.
    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_450_000) return error(413, 'Request too large');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const message = JSON.parse(body.toString('utf8'));
      if (!message || typeof message !== 'object' || Array.isArray(message) ||
          message.jsonrpc !== '2.0' || typeof message.method !== 'string') return error(400, 'Invalid MCP request');
      if (message.method === 'tools/call' && (!lease || active !== lease || lease.signal?.aborted))
        return error(409, 'No active recording job');
      const url = new URL(endpoint);
      if (lease) url.searchParams.set('job', lease.id);
      const signals = [AbortSignal.timeout(30_000), signal, lease?.signal].filter(Boolean);
      const response = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any(signals), body,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(req.headers['mcp-protocol-version'] ? { 'MCP-Protocol-Version': req.headers['mcp-protocol-version'] } : {}) },
      });
      const payload = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, {
        'Cache-Control': 'no-store',
        ...(response.headers.get('content-type') ? { 'Content-Type': response.headers.get('content-type') } : {}),
      });
      res.end(payload);
    } catch {
      if (!res.writableEnded) error(502, 'LoopBody MCP request failed');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const shutdown = () => {
    if (closePromise) return closePromise;
    closing = true;
    active = null;
    signal?.removeEventListener('abort', abort);
    closePromise = new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    return closePromise;
  };
  const abort = () => { void shutdown(); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) { await shutdown(); throw new Error('Connection cancelled'); }
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/mcp', secret,
    activate(id, turnSignal) {
      if (closing || active || !/^[a-f0-9]{32}$/.test(id) || turnSignal?.aborted)
        throw new Error('Invalid or overlapping recording job');
      const lease = { id, signal: turnSignal };
      active = lease;
      return () => { if (active === lease) active = null; };
    },
    close: shutdown,
  };
}
