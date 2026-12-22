// The Worker itself, run inside workerd as a request reaches it. The three checks at the end are the ones the release
// routine makes on the live Worker (scripts/release.mjs): they need no sign-in.
import { SELF } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';

const HOST = 'https://whim.finlaycrasnier.com';

describe('the Worker in the Workers runtime', () => {
  test('the home page answers 200', async () => {
    const res = await SELF.fetch(`${HOST}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
  });

  test('the OAuth server metadata is valid JSON that names the endpoints', async () => {
    const res = await SELF.fetch(`${HOST}/.well-known/oauth-authorization-server`);
    expect(res.status).toBe(200);
    const meta = await res.json();
    expect(meta.issuer).toBe(HOST);
    expect(meta.authorization_endpoint).toMatch(/^https:\/\/whim\.finlaycrasnier\.com\//);
    expect(meta.token_endpoint).toMatch(/^https:\/\/whim\.finlaycrasnier\.com\//);
  });

  test('an unsigned POST to /mcp gets 401 with a WWW-Authenticate header', async () => {
    const res = await SELF.fetch(`${HOST}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBeTruthy();
  });

  test('a request for any other host gets 404', async () => {
    const res = await SELF.fetch('https://example.com/');
    expect(res.status).toBe(404);
  });

  test("one address is refused after a day's count of registrations (the Cache API of workerd), and another is not", async () => {
    const register = (address) =>
      SELF.fetch(`${HOST}/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': address },
        body: JSON.stringify({ client_name: 'Muse', redirect_uris: ['https://client.example/cb'], token_endpoint_auth_method: 'none' }),
      });
    const statuses = [];
    for (let i = 0; i < 310; i += 1) statuses.push((await register('203.0.113.7')).status);
    expect(statuses.filter((s) => s === 201).length).toBe(300);
    expect(statuses.at(-1)).toBe(429);
    expect((await register('198.51.100.4')).status).toBe(201);
  }, 30_000);
});
