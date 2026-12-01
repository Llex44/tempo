import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { LcuClient, LcuHttpError, LcuMethodNotAllowedError, assertReadOnly } from './client.ts';

test('assertReadOnly allows only GET', () => {
  assert.doesNotThrow(() => assertReadOnly('GET'));
  assert.doesNotThrow(() => assertReadOnly('get'));
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', '', 'CONNECT']) {
    assert.throws(() => assertReadOnly(m), LcuMethodNotAllowedError, m);
  }
});

test('LcuClient rejects write methods without any network access', async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.end('{}'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const client = new LcuClient({ port, password: 'pw', protocol: 'http' });
  try {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await assert.rejects(client.request(m, '/lol-champ-select/v1/session/actions/1'), LcuMethodNotAllowedError);
    }
    assert.equal(hits, 0);
    // No convenience write methods exist.
    for (const name of ['post', 'put', 'patch', 'delete', 'del']) assert.equal((client as any)[name], undefined, name);
  } finally {
    client.close();
    server.close();
  }
});

test('LcuClient.get sends GET with basic auth to loopback and parses JSON', async () => {
  const seen: Array<{ method?: string; url?: string; auth?: string }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    if (req.url === '/missing') { res.statusCode = 404; res.end('{}'); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify('ChampSelect'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const client = new LcuClient({ port, password: 'secret', protocol: 'http' });
  try {
    assert.equal(await client.get<string>('/lol-gameflow/v1/gameflow-phase'), 'ChampSelect');
    await assert.rejects(client.get('/missing'), (err: unknown) => err instanceof LcuHttpError && err.status === 404);
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].auth, 'Basic ' + Buffer.from('riot:secret').toString('base64'));
    assert.ok(!JSON.stringify(client).includes('secret'));
  } finally {
    client.close();
    server.close();
  }
});

test('no write verbs or global TLS override anywhere in server/lcu', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(!/method:\s*['"](POST|PUT|PATCH|DELETE)['"]/i.test(src), `${f} issues a write method`);
    assert.ok(!/process\.env(\.|\[['"])NODE_TLS_REJECT_UNAUTHORIZED/.test(src), `${f} touches NODE_TLS_REJECT_UNAUTHORIZED`);
    assert.ok(!/\b2999\b/.test(src), `${f} references the Live Client Data API`);
  }
});
