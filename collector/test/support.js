// Stand-ins for the collector's bindings: the connector's in-memory D1 (every real migration, 0006 included), a
// queue that keeps what it is sent, Workers AI with canned answers and their token counts, a key-value store, and a
// fetch that serves saved pages by address.
import { readFileSync } from 'node:fs';
import { FakeD1 } from '../../worker/test/support/fake-d1.js';
import { Db } from '../src/db.js';
import { Usage } from '../src/usage.js';
import { runJob } from '../src/consumer.js';
import { photoBook } from '../src/place-photos.js';

export { FakeD1 };

export const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// A queue that keeps what it is sent, with the moment each message comes due (clock() plus its delay).
export function fakeQueue(clock = () => 0) {
  const sent = [];
  const add = (body, delaySeconds = 0) => sent.push({ body, delaySeconds, dueMs: clock() + delaySeconds * 1000 });
  return {
    sent,
    async send(body, opts = {}) {
      add(body, opts.delaySeconds ?? 0);
    },
    async sendBatch(messages) {
      for (const m of messages) add(m.body, m.delaySeconds ?? 0);
    },
    take() {
      return sent.splice(0, sent.length);
    },
  };
}

export function fakeKv() {
  const map = new Map();
  return {
    map,
    puts: 0,
    deletes: 0,
    async get(key, type) {
      const v = map.get(key);
      if (v === undefined) return null;
      if (type === 'arrayBuffer') return v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : new TextEncoder().encode(v).buffer;
      return typeof v === 'string' ? v : new TextDecoder().decode(v);
    },
    async put(key, value) {
      this.puts += 1;
      map.set(key, value);
    },
    async delete(key) {
      this.deletes += 1;
      map.delete(key);
    },
  };
}

const WRITTEN = {
  description: 'A night of live music by local bands. Guests stand near the stage and listen.',
  rewrite: 'Guests stand and listen to loud live bands play their own songs on a small stage. It takes little effort and little skill. People come alone or with friends and stay in the crowd as an audience. The show is indoors in a dark music room with a bar. The mood is lively and loud.',
  profile: 'The room feels busy and warm, with people close to the stage. Music fans of many ages come to hear new bands. The pace is steady with short breaks between sets. The sound is loud and the mood is lively and friendly.',
};

// Workers AI with fixed answers. calls lists every model asked. decide sets the keep-or-skip answer.
// written: the write model's texts, when they differ from the check model's.
export { WRITTEN };

export function fakeAi({ keep = true, kind = 'live_shows', texts = WRITTEN, written = texts, failWrite = false, down = false } = {}) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push(model);
      if (model.includes('embedding')) {
        const v = Array.from({ length: 1024 }, (_, i) => Math.sin(i + input.text[0].length));
        return { shape: [1, 1024], data: [v], usage: { prompt_tokens: 80, total_tokens: 80 } };
      }
      if (down) throw new Error('Workers AI is down');
      if (failWrite) return { response: 'busy', usage: { prompt_tokens: 900, completion_tokens: 5 } };
      const decide = input.messages[0].content.includes('Also decide');
      const body = model.includes('gemma') ? texts : { ...(decide ? { keep, why: keep ? '' : 'a business event', kind } : {}), ...written };
      return { response: JSON.stringify(body), usage: { prompt_tokens: 900, completion_tokens: 250 } };
    },
  };
}

// A fetch that answers from a map of address to { status, body, headers }. robots.txt allows everything unless the
// map says otherwise. requests lists every address asked.
export function fakeFetch(pages) {
  const requests = [];
  const fn = async (url) => {
    requests.push(url);
    const page = pages[url] ?? (url.endsWith('/robots.txt') ? { status: 200, body: 'User-agent: *\nAllow: /\n' }
      : url.startsWith('https://nominatim.openstreetmap.org/search') ? { status: 200, body: JSON.stringify([{ lat: '37.7749', lon: '-122.4194', osm_type: 'node', osm_id: 42 }]) }
      : { status: 404, body: 'not found' });
    const body = typeof page.body === 'string' ? new TextEncoder().encode(page.body) : page.body;
    return new Response(body, { status: page.status ?? 200, headers: page.headers ?? {} });
  };
  fn.requests = requests;
  return fn;
}

// The bindings of one test. now is a UTC moment as text. photos: the venue and stock photos (place-photos.js), none
// unless a test gives some, so no test depends on the generated list.
export function makeEnv({ now = '2026-12-13T18:00:00Z', activities = false, pages = {}, ai = fakeAi(), d1 = null, photos = { places: {}, stock: {} } } = {}) {
  const env = {
    d1: d1 ?? new FakeD1({ activities }),
    queue: fakeQueue(() => env.nowMs),
    ai,
    photos: photoBook(photos),
    cards: fakeKv(),
    log: fakeKv(),
    fetchFn: fakeFetch(pages),
    fonts: () => ({ w500: 'AA==', w800: 'AA==' }),
    launch: async () => {
      throw new Error('no browser in tests');
    },
    nowMs: Date.parse(now),
  };
  return env;
}

// Timer deps for an env: a Db, the day's usage.
export async function timerDeps(env) {
  const db = new Db(env.d1);
  const usage = await Usage.load(db, env.nowMs);
  return { ...env, db, usage };
}

// Runs the queued jobs as the queue would deliver them: always the message that comes due first, with the clock moved
// to its due moment (and on by a second per run), up to max runs. Returns the step results.
export async function drain(env, { max = 1000 } = {}) {
  const results = [];
  let runs = 0;
  while (env.queue.sent.length && runs < max) {
    let first = 0;
    for (let i = 1; i < env.queue.sent.length; i += 1) if (env.queue.sent[i].dueMs < env.queue.sent[first].dueMs) first = i;
    const [msg] = env.queue.sent.splice(first, 1);
    env.nowMs = Math.max(env.nowMs + 1000, msg.dueMs);
    results.push(await runJob({ ...env, db: new Db(env.d1) }, msg.body.id, { again: msg.body.again === 1 }));
    runs += 1;
  }
  return results;
}

// A clock for simulate(): it moves only when every running job waits. sleep(ms) resolves when the clock reaches
// now + ms.
export function simClock(startMs) {
  const timers = [];
  const sim = {
    nowMs: startMs,
    timers,
    now: () => sim.nowMs,
    sleep: (ms) => new Promise((resolve) => timers.push({ at: sim.nowMs + Math.max(0, ms), resolve })),
  };
  return sim;
}

// Lets every job run until it waits on the clock: the stand-ins answer at once, so a few turns of the event loop
// are enough.
const settle = async () => {
  for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

// Runs the queued jobs as the queue delivers them, with several consumers at once (wrangler.jsonc max_concurrency 4)
// and the simulated clock. Each job gets sleep and clock, so it can wait for a busy site inside the consumer as in the
// Worker. late(message): how many ms after its due moment a message comes (queue delivery is not exact); read once a
// message. wait: false runs the jobs without sleep and clock, so a busy site sends a job back to the queue at once.
// Returns { results, maxQueries }: each run's step result with its job id and its start and end times, and
// the most D1 queries one run made.
export async function simulate(env, sim, { consumers = 4, max = 1000, late = () => 0, wait = true } = {}) {
  const results = [];
  const lateness = new WeakMap();
  const dueOf = (m) => {
    if (!lateness.has(m)) lateness.set(m, late(m));
    return m.dueMs + lateness.get(m);
  };
  let running = 0;
  let started = 0;
  let maxQueries = 0;
  env.nowMs = sim.nowMs;
  for (;;) {
    while (running < consumers && started < max) {
      let first = -1;
      for (let i = 0; i < env.queue.sent.length; i += 1) {
        const due = dueOf(env.queue.sent[i]);
        if (due <= sim.nowMs && (first < 0 || due < dueOf(env.queue.sent[first]))) first = i;
      }
      if (first < 0) break;
      const [msg] = env.queue.sent.splice(first, 1);
      const db = new Db(env.d1);
      const startMs = sim.nowMs;
      running += 1;
      started += 1;
      runJob({ ...env, db, nowMs: startMs, ...(wait ? { sleep: sim.sleep, clock: sim.now } : {}) }, msg.body.id, { again: msg.body.again === 1 })
        .then((r) => results.push({ ...r, id: msg.body.id, again: msg.body.again === 1, startMs, endMs: sim.nowMs }))
        .catch((err) => results.push({ outcome: 'threw', error: String(err?.stack ?? err), id: msg.body.id }))
        .finally(() => {
          running -= 1;
          maxQueries = Math.max(maxQueries, db.queries);
        });
    }
    await settle();
    const nextTimer = Math.min(...sim.timers.map((t) => t.at));
    const nextMessage = running < consumers && started < max ? Math.min(...env.queue.sent.map(dueOf)) : Infinity;
    const next = Math.min(nextTimer, nextMessage);
    if (!Number.isFinite(next)) break;
    sim.nowMs = Math.max(sim.nowMs, next);
    env.nowMs = sim.nowMs;
    for (const t of sim.timers.filter((x) => x.at <= sim.nowMs)) {
      sim.timers.splice(sim.timers.indexOf(t), 1);
      t.resolve();
    }
  }
  return { results, maxQueries };
}
