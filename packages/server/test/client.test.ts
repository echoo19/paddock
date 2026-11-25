import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { longRequest } from '../src/client.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('longRequest', () => {
  it('sends the body and headers and returns status, headers, and parsed JSON', async () => {
    const url = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(201, { 'content-type': 'application/json', 'retry-after': '7' });
        res.end(
          JSON.stringify({
            method: req.method,
            auth: req.headers.authorization,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
          }),
        );
      });
    });
    const res = await longRequest(`${url}/api/x`, {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ a: 'é' }),
    });
    expect(res.status).toBe(201);
    expect(res.header('Retry-After')).toBe('7');
    expect(res.header('x-missing')).toBeNull();
    expect(res.json).toEqual({ method: 'POST', auth: 'Bearer t', body: { a: 'é' } });
  });

  it('waits for a slow answer and leaves a non-JSON body undefined', async () => {
    const url = await listen((_req, res) => {
      setTimeout(() => res.end('not json'), 1200);
    });
    const res = await longRequest(url, { method: 'GET' });
    expect(res.status).toBe(200);
    expect(res.json).toBeUndefined();
  });

  it('rejects when nothing listens', async () => {
    const url = await listen((_req, res) => res.end());
    const dead = url;
    await new Promise<void>((r) => (servers.pop() as Server).close(() => r()));
    await expect(longRequest(dead, { method: 'GET' })).rejects.toThrow();
  });
});
