// A source that writes one event with no end for every calendar day of a run (register: falseDailyRuns). Its dates and
// times are not real, so the item is left out. Made-up pages only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqliteAvailable } from '../../worker/test/support/fake-d1.js';
import { PARSERS } from '../src/parse/index.js';
import { SOURCES, SOURCE_BY_ID } from '../src/sources.js';
import { FALSE_DAILY_RUN, extract, falseDailyRun } from '../src/extract.js';
import { cleanup } from '../src/cleanup.js';
import { applyUpdates } from '../src/golive.js';
import { stageItems } from '../src/pages.js';
import { statusFromSessions } from '../src/repeats.js';
import { discover } from '../src/runs.js';
import { addJobs } from '../src/jobs.js';
import { runJob } from '../src/consumer.js';
import { Db } from '../src/db.js';
import { drain, makeEnv, timerDeps } from './support.js';

const skip = !sqliteAvailable;
const HARROW = SOURCE_BY_ID.get('harrowarts');
const LIST = 'https://harrowarts.com/whats-on';
const PAGE = 'https://harrowarts.com/events/';
const NOW = Date.parse('2026-12-01T09:00:00Z');

// The days from a first day, as 2027-01-04.
const days = (from, count) => Array.from({ length: count }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
const weekdays = (list) => list.filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
// Local start times with no offset, as the page writes them.
const at = (list, time) => list.map((d) => `${d}T${time}`);

const eventPage = (slug, title, starts) => `<html><head><script type="application/ld+json">${JSON.stringify(starts.map((startDate) => ({
  '@context': 'https://schema.org', '@type': 'Event', name: title, url: `${PAGE}${slug}`, startDate, location: { '@type': 'Place', name: 'Harrow Arts Centre' },
})))}</script></head><body><h1>${title}</h1></body></html>`;

function read(slug, title, starts, source = HARROW) {
  const body = eventPage(slug, title, starts);
  const { items } = PARSERS.jsonld(body, { url: `${PAGE}${slug}`, nowMs: NOW, source, context: null, step: 'item' });
  assert.equal(items.length, 1);
  return { item: items[0], body, got: extract(items[0], { source, pageUrl: `${PAGE}${slug}`, body, nowMs: NOW }) };
}
const dropped = (starts) => read('example', 'Example Show', starts).got.dropped === FALSE_DAILY_RUN;

const AT_MIDNIGHT = [...at(days('2027-01-04', 10), '00:00:00'), ...at(days('2027-01-14', 3), '00:30:00')];
// Every day from 14 December to 3 January, Christmas Day included.
const EVERY_DAY = at(days('2026-12-14', 21), '10:00:00');

test('only the Harrow Arts Centre is flagged', () => {
  assert.deepEqual(SOURCES.filter((s) => s.falseDailyRuns).map((s) => s.id), ['harrowarts']);
});

test('a run filled in at midnight, or on every day of the week, is left out', () => {
  assert.ok(dropped(AT_MIDNIGHT));
  // Weekdays only: the hour alone says it.
  assert.ok(dropped(at(days('2027-01-04', 5), '00:00:00')));
  assert.ok(dropped(EVERY_DAY));
  // In summer the local midnight is 23:00 the day before in UTC: the hour and the weekend are read in London.
  const summer = read('summer', 'Example Show', at(days('2027-07-05', 5), '00:00:00'));
  assert.equal(summer.item.sessions[0].start, '2027-07-04T23:00:00Z');
  assert.equal(summer.got.dropped, FALSE_DAILY_RUN);
  // Thursday to Monday at 00:30 local: the Friday in UTC is a Thursday, and both weekend days are local ones.
  assert.ok(dropped(at(days('2027-07-08', 5), '00:30:00')));
  // Wednesday to Sunday.
  assert.ok(dropped(at(days('2027-07-07', 5), '10:00:00')));
});

test('real dates pass: weekday sessions, two shows a day, single performances and a weekly class', () => {
  assert.ok(!dropped(at(weekdays(days('2027-01-04', 26)), '10:00:00')));
  assert.ok(!dropped(at(weekdays(days('2027-07-05', 26)), '10:00:00')));
  const panto = days('2026-12-18', 12).flatMap((d) => [`${d}T14:00:00`, `${d}T18:00:00`]);
  assert.ok(!dropped(panto));
  assert.ok(!dropped(['2027-01-09T19:30:00']));
  assert.ok(!dropped(['2027-01-09T19:30:00', '2027-01-16T19:30:00']));
  assert.ok(!dropped(at(['2027-01-09', '2027-01-16', '2027-01-23', '2027-01-30', '2027-02-06', '2027-02-13'], '10:00:00')));
  // Four days in a row over a weekend are too few to tell.
  assert.ok(!dropped(at(days('2027-01-08', 4), '10:00:00')));
});

test('a session with an end, or a source without the flag, is left alone', () => {
  const sessions = days('2027-01-04', 7).map((d) => ({ start: `${d}T10:00:00Z`, day: null, end: null, status: 'live' }));
  assert.ok(falseDailyRun(HARROW, sessions));
  assert.ok(!falseDailyRun(HARROW, [{ ...sessions[0], end: '2027-01-04T17:00:00Z' }, ...sessions.slice(1)]));
  assert.ok(!falseDailyRun(SOURCE_BY_ID.get('headstone'), sessions));
});

test('an exhibition written as one span with a last day passes', () => {
  for (const [startDate, endDate] of [['2027-01-04T10:00:00', '2027-01-20T17:00:00'], ['2027-01-04', '2027-01-20']]) {
    const body = `<html><head><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'ExhibitionEvent',
      name: 'Example Exhibition', url: `${PAGE}example-exhibition`, startDate, endDate, location: { '@type': 'Place', name: 'Harrow Arts Centre' } })}</script></head><body><h1>Example Exhibition</h1></body></html>`;
    const { items } = PARSERS.jsonld(body, { url: `${PAGE}example-exhibition`, nowMs: NOW, source: HARROW, context: null, step: 'item' });
    assert.equal(items.length, 1);
    assert.ok(items[0].sessions.length >= 5);
    const got = extract(items[0], { source: HARROW, pageUrl: `${PAGE}example-exhibition`, body, nowMs: NOW });
    assert.ok(got.record, got.dropped);
  }
});

const WEEKDAY_RUN = at(weekdays(days('2027-01-04', 26)), '10:00:00');

test('a run with some items left out passes its check and stages the rest', { skip }, async () => {
  const shows = [['example-weekday-show', 'Example Weekday Show', WEEKDAY_RUN], ['example-play', 'Example Play', ['2027-01-09T19:30:00']],
    ['example-talk', 'Example Talk', ['2027-01-12T19:30:00']], ['example-gallery', 'Example Gallery Show', EVERY_DAY], ['example-wall', 'Example Wall Show', AT_MIDNIGHT]];
  const pages = { [LIST]: { body: shows.map(([slug]) => `<a href="${PAGE}${slug}">x</a>`).join('') } };
  for (const [slug, title, starts] of shows) pages[`${PAGE}${slug}`] = { body: eventPage(slug, title, starts) };
  const env = makeEnv({ now: '2026-12-01T10:00:00Z', pages });
  const deps = await timerDeps(env);
  env.d1.db.prepare(`INSERT INTO collector_sources (id, last_good_items) VALUES ('harrowarts', 5) ON CONFLICT (id) DO UPDATE SET last_good_items = 5`).run();
  await discover(deps, { only: ['harrowarts'] });
  await deps.usage.flush(deps.db);
  const results = await drain(env);
  assert.equal(results.filter((r) => r.dropped?.includes(FALSE_DAILY_RUN)).length, 2);
  assert.deepEqual(env.d1.rows('SELECT result, item_count, filled_count FROM collector_runs').map((r) => ({ ...r })), [{ result: 'passed', item_count: 3, filled_count: 3 }]);
  const keys = (skipped) => env.d1.rows(`SELECT item_key FROM collector_staging WHERE (state = 'skipped') = ?1 ORDER BY item_key`, skipped ? 1 : 0)
    .map((r) => r.item_key.slice(PAGE.length));
  assert.deepEqual(keys(false), ['example-play', 'example-talk', 'example-weekday-show']);
  assert.deepEqual(keys(true), ['example-gallery', 'example-wall']);
});

// Stages one page as a run would.
async function stage(env, slug, starts, source = HARROW) {
  const { item, body } = read(slug, 'Example Gallery Show', starts, source);
  env.d1.db.prepare(`INSERT INTO collector_sources (id) VALUES ('harrowarts') ON CONFLICT DO NOTHING`).run();
  env.d1.db.prepare(`INSERT INTO collector_runs (id, source_id, started_at) VALUES (1, 'harrowarts', '2026-12-01T00:00:00Z') ON CONFLICT DO NOTHING`).run();
  return stageItems(await timerDeps(env), source, { run_id: 1 }, `${PAGE}${slug}`, body, [item]);
}
const UNFLAGGED = { ...HARROW, falseDailyRuns: false };
const ready = (env) => env.d1.db.exec(`UPDATE collector_staging SET state = 'ready' WHERE state = 'staged'`);
const staged = (env) => env.d1.rows('SELECT state, reason FROM collector_staging').map((r) => ({ ...r }));

test('a record staged before the flag never goes live', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-01T10:00:00Z' });
  await stage(env, 'example-gallery', EVERY_DAY, UNFLAGGED);
  ready(env);
  // The model job may come before the next read of the source.
  const db = new Db(env.d1);
  const target = String(env.d1.rows('SELECT id FROM collector_staging')[0].id);
  const [job] = await addJobs(db, { nowMs: env.nowMs }, [{ step: 'model', target, sourceId: 'harrowarts' }]);
  env.d1.db.exec(`UPDATE collector_jobs SET state = 'sent'`);
  assert.equal((await runJob({ ...env, db }, job.id)).outcome, 'skipped');
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  assert.equal(env.d1.count('activities'), 0);
  assert.equal(env.ai.calls.length, 0);
});

test('the next read skips a waiting record, and the last days of the run do not bring it back', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-01T10:00:00Z' });
  await stage(env, 'example-gallery', EVERY_DAY, UNFLAGGED);
  ready(env);
  const got = await stage(env, 'example-gallery', EVERY_DAY);
  assert.deepEqual(got.dropped, [FALSE_DAILY_RUN]);
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  await stage(env, 'example-gallery', EVERY_DAY.slice(-3));
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
});

test('a record that failed before the flag is skipped, and its last days do not bring it back', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-01T10:00:00Z' });
  await stage(env, 'example-gallery', EVERY_DAY, UNFLAGGED);
  env.d1.db.exec(`UPDATE collector_staging SET state = 'failed'`);
  await stage(env, 'example-gallery', EVERY_DAY);
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  await stage(env, 'example-gallery', EVERY_DAY.slice(-3));
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
});

test('a run seen for the first time is kept as skipped, and its last days never go live', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-01T10:00:00Z' });
  const updated = () => env.d1.rows('SELECT updated_at FROM collector_staging').map((r) => r.updated_at);
  assert.deepEqual((await stage(env, 'example-gallery', EVERY_DAY)).dropped, [FALSE_DAILY_RUN]);
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  const first = updated();
  // A repeat read writes nothing.
  env.nowMs += 7 * 86400000;
  await stage(env, 'example-gallery', EVERY_DAY);
  assert.deepEqual(updated(), first);
  // The last three days alone pass the check, and the row stays skipped.
  const got = await stage(env, 'example-gallery', EVERY_DAY.slice(-3));
  assert.deepEqual(got.dropped, []);
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  ready(env);
  await applyUpdates(await timerDeps(env));
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  assert.equal(env.d1.count('activities'), 0);
});

test('a live activity ended by hand stays ended', { skip }, async () => {
  const env = makeEnv({ now: '2026-12-01T10:00:00Z' });
  const db = env.d1.db;
  db.prepare(`INSERT INTO activities (id, public_id, city, title, status, place_name, kind, currency) VALUES (1, 'wfc-example', 'watford', 'Example Gallery Show', 'ended', 'Harrow Arts Centre', 'arts_and_culture', 'GBP')`).run();
  db.prepare(`INSERT INTO sessions (activity_id, starts_at, status, is_past) VALUES (1, '2026-12-14T10:00:00Z', 'live', 0)`).run();
  db.prepare(`INSERT INTO collector_items (source_id, item_key, fingerprint, first_seen_at, last_seen_at, activity_id, owner)
    VALUES ('harrowarts', ?, 'old', '2026-11-20T10:00:00Z', '2026-11-20T10:00:00Z', 1, 1)`).run(`${PAGE}example-gallery`);
  const status = () => env.d1.rows('SELECT status FROM activities')[0].status;
  const after = async () => {
    await applyUpdates(await timerDeps(env));
    await (await timerDeps(env)).db.run(statusFromSessions('?1', '?2'), 1, '2026-12-01T10:00:00Z');
    await cleanup(await timerDeps(env));
    assert.equal(status(), 'ended');
  };
  await stage(env, 'example-gallery', EVERY_DAY);
  assert.deepEqual(staged(env), [{ state: 'skipped', reason: FALSE_DAILY_RUN }]);
  await after();
  // The last days of the run are too few to tell apart. They update the stored record, which stays ended.
  await stage(env, 'example-gallery', EVERY_DAY.slice(-3));
  ready(env);
  await after();
});
