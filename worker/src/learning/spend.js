// Learning: the usual spend ("Habits" under "Learning from replies" in planning/03-architecture.md).
//
// The usual spend is the higher of two values: the starting value, and the median of the starting value repeated
// USUAL_SPEND_START_YESES times with the price of each activity the person said yes to. So a yes can raise it and
// never lowers it, and one expensive evening does not move it.
//
// Matching works it out at each pick from the rows YES_PRICES_SQL reads (matching/query.js) and stores nothing. The
// rows are few, the value is never out of date, and it is right for a person who asks in a city with another currency.
import { cityByKey } from '../cities.js';
import { costStepCents, USUAL_SPEND_CENTS, USUAL_SPEND_START_YESES } from '../matching/provisional.js';

// startCents: the starting value in minor units, or null for none. It is the city's usual spend. A usual spend the
// person states would go here in its place, once Whim collects one.
// prices: the price of each activity the person said yes to, one per activity, in the same currency.
// Returns whole minor units, or null with no starting value.
export function usualSpend(startCents, prices) {
  if (startCents === null) return null;
  const values = [...Array(USUAL_SPEND_START_YESES).fill(startCents), ...prices].sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 === 1 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
  return Math.max(startCents, median);
}

// The prices that count, one per activity: the newest yes with a known price in this currency.
// rows: YES_PRICES_SQL's rows, newest first. A row with no stored currency (no listed price) takes the currency of
// its activity's city.
export function yesPrices(rows, currency) {
  const byActivity = new Map();
  for (const r of rows) {
    if (r.price_cents === null || byActivity.has(r.activity_id)) continue;
    if ((r.currency ?? cityByKey(r.city)?.currency) === currency) byActivity.set(r.activity_id, r.price_cents);
  }
  return [...byActivity.values()];
}

// The spend values the price factor applies for one pick in a city.
// Returns { usualCents, stepCents (both null for a city with no usual spend), source ('learned' when the yeses raised
// the usual spend above the city's, else 'city'), yeses (how many activities counted) }.
export function spendFor(cityKey, rows) {
  const city = cityByKey(cityKey);
  const start = city ? USUAL_SPEND_CENTS[city.key] ?? null : null;
  const prices = city ? yesPrices(rows, city.currency) : [];
  const usualCents = usualSpend(start, prices);
  return {
    usualCents,
    stepCents: usualCents === null ? null : costStepCents(usualCents),
    source: usualCents !== start ? 'learned' : 'city',
    yeses: prices.length,
  };
}
