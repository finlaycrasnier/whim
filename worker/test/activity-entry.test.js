// The answer lines for a database activity: When, Cost, duration and age.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whenText, costText, durationText, ageText, whatAndWhere, SENTENCE_MAX_CHARS } from '../src/activity-entry.js';

const TZ = 'America/Los_Angeles';

test('When shows the session day and times, the start alone with no end, or the day alone', () => {
  const session = (startsAt, endsAt, startOn = null) => ({ session: { startsAt, endsAt, startOn }, slotStartsAt: startsAt, slotEndsAt: endsAt });
  assert.equal(whenText(session('2026-12-13T03:00:00Z', '2026-12-13T05:00:00Z'), TZ), 'Sat 2026-12-12, 19:00-21:00');
  assert.equal(whenText(session('2026-12-13T03:00:00Z', null), TZ), 'Sat 2026-12-12, 19:00');
  assert.equal(whenText(session(null, null, '2026-12-12'), TZ), 'Sat 2026-12-12, time not listed');
});

test('When for an activity with no session shows the window the visit can use', () => {
  const window = { session: null, slotStartsAt: '2026-12-13T18:30:00Z', slotEndsAt: '2026-12-13T20:30:00Z' };
  assert.equal(whenText(window, TZ), 'Sun 2026-12-13, between 10:30 and 12:30');
});

test('Cost is Free only for a price of 0, Price not listed when unknown, and the price text when it says more', () => {
  const cost = (price_amount, price_text = null, currency = 'USD') => costText({ price_amount, price_text, currency });
  assert.equal(cost(0), 'Free');
  assert.equal(cost(0, 'Free'), 'Free');
  assert.equal(cost(0, 'Free, donations welcome'), 'Free, donations welcome');
  assert.equal(cost(null), 'Price not listed');
  assert.equal(cost(null, 'Free'), 'Price not listed');
  assert.equal(cost(2500), '$25');
  assert.equal(cost(1999), '$19.99');
  assert.equal(cost(2500, '$25'), '$25');
  assert.equal(cost(2500, '$25.00'), '$25');
  assert.equal(cost(2500, '$25 adults, $15 children'), '$25 adults, $15 children');
  // A text of Free beside an amount above 0 contradicts it, and the amount wins.
  assert.equal(cost(2500, 'Free'), '$25');
});

test('duration and age read as plain words, and are empty when unknown', () => {
  assert.equal(durationText({ duration_min_minutes: 60, duration_max_minutes: 120 }), '1 to 2 hours');
  assert.equal(durationText({ duration_min_minutes: 90, duration_max_minutes: null }), '90 minutes');
  assert.equal(durationText({ duration_min_minutes: 45, duration_max_minutes: 60 }), '45 to 60 minutes');
  assert.equal(durationText({ duration_min_minutes: null, duration_max_minutes: 60 }), '');
  assert.equal(ageText({ min_age: 21, id_required: 1 }), '21 and over, ID required');
  assert.equal(ageText({ min_age: 18, id_required: null }), '18 and over');
  assert.equal(ageText({ min_age: null, id_required: 1 }), '');
});

test('what an activity is: the first sentence of its description, not a repeat of its title, cut on a word', () => {
  const hook = (title, description) => whatAndWhere({ title, description, place: { name: '' } }).hook;
  assert.equal(hook('Example Night', 'A quiz night with Mr. Example. Teams of four.'), 'A quiz night with Mr. Example.');
  assert.equal(hook('Example Night', ''), '');
  assert.equal(hook('Example Night', 'EXAMPLE NIGHT.'), '');
  assert.equal(hook('Example Night', 'Example Night! A quiz night in a bar. Teams of four.'), 'A quiz night in a bar.');
  const long = hook('Example Night', `A quiz night${', with another round of questions'.repeat(20)}.`);
  assert.ok(long.length <= SENTENCE_MAX_CHARS, `${long.length}`);
  assert.match(long, /^A quiz night, with .*\b(?:with|another|round|of|questions)\.\.\.$/);
});

test('where an activity is: the place name, unless the title or the sentence already gives it', () => {
  const where = (name, title, description) => whatAndWhere({ title, description, place: { name } }).where;
  assert.equal(where('Example Square', 'Alley Stories', 'A guided walk.'), 'Example Square');
  assert.equal(where('The Example Hall', 'A Band', 'A concert at the Example Hall, a small venue.'), '');
  assert.equal(where('Example Hall', 'Example Hall', 'A small museum.'), '');
  assert.equal(where('Hall', 'A Band', 'A show about whalls.'), 'Hall', 'part of a word is no name');
  assert.equal(where('Garden', 'A Walk', 'A walk in a walled garden.'), 'Garden', 'a common word is no name');
  assert.equal(where('', 'A Band', 'A concert.'), '');
});
