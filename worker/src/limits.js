// Limits on the two open sign-in addresses that write KV: /register stores a client and /authorize stores a sign-in in
// progress. Anyone can call them, and the free plan allows 1,000 KV writes a day for everything, token refresh
// included. So each caller address gets a burst limit and a daily one. Neither writes KV or D1:
// - The burst limit is the Workers rate-limiting binding SIGN_IN_LIMIT (wrangler.jsonc), 30 requests in 60 seconds.
// - The daily limit is a count in the Cache API, DAILY_LIMITS a UTC day.
// Cloudflare keeps both per location, and both are approximate, so many addresses together can still use up the day.
// A missing or failing limit lets the request through: a sign-in must never fail because of it.

// The requests that count: the ones that reach a KV write. Any other method gets its 405 with no write.
const LIMITED_METHODS = { '/register': ['POST'], '/authorize': ['GET', 'POST'] };

// Requests a day from one address to one path. A sign-in makes one to /register and two to /authorize. /register has the
// higher limit because an agent service may register every person from one address of its own, while /authorize comes
// from the person's own browser.
export const DAILY_LIMITS = Object.freeze({ '/register': 300, '/authorize': 100 });

const DAY_SECONDS = 86_400;

// The caller's address, or null when Cloudflare sent none (tests, local). An IPv6 caller usually holds a whole /64
// network, so its first four groups are the key.
export function callerKey(request) {
  const address = request.headers.get('cf-connecting-ip');
  if (!address) return null;
  if (!address.includes(':')) return address;
  const [head, tail] = address.toLowerCase().split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const rest = tail === '' ? [] : tail.split(':');
    while (groups.length + rest.length < 8) groups.push('0');
    groups.push(...rest);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

async function overBurst(env, key) {
  if (!env.SIGN_IN_LIMIT) return false;
  try {
    return (await env.SIGN_IN_LIMIT.limit({ key })).success === false;
  } catch (err) {
    console.warn('whim: burst limit failed', err && err.name);
    return false;
  }
}

async function overDay(pathname, caller, now) {
  const cache = globalThis.caches?.default;
  if (!cache) return false;
  const url = `https://sign-in-limit.invalid${pathname}/${now.toISOString().slice(0, 10)}/${encodeURIComponent(caller)}`;
  try {
    const hit = await cache.match(url);
    const count = hit ? Number(await hit.text()) : 0;
    if (count >= DAILY_LIMITS[pathname]) return true;
    await cache.put(url, new Response(String(count + 1), { headers: { 'Cache-Control': `max-age=${DAY_SECONDS}` } }));
  } catch (err) {
    console.warn('whim: daily limit failed', err && err.name);
  }
  return false;
}

// Whether to refuse this request. Returns the seconds to wait, for Retry-After, or null to let it through.
export async function signInLimit(request, env, pathname, now = new Date()) {
  if (!Object.hasOwn(LIMITED_METHODS, pathname) || !LIMITED_METHODS[pathname].includes(request.method)) return null;
  const caller = callerKey(request);
  if (caller === null) return null;
  if (await overBurst(env, `${pathname} ${caller}`)) return 60;
  if (await overDay(pathname, caller, now)) return DAY_SECONDS - (Math.floor(now.getTime() / 1000) % DAY_SECONDS);
  return null;
}
