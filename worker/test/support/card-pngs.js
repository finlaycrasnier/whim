// Card images for tests. The interview pictures and the first-pick placeholder are optional keys of CARD_PNGS:
// scripts/build-card-assets.mjs adds them only when their files exist. Tests that do not test them use
// BASE_PNGS, so their answers stay the same whether or not the real CARD_PNGS has those keys. Tests that do test
// them add the fake images below.
import { CARD_PNGS } from '../../src/card-assets.js';

export const OPTIONAL_KEYS = Object.freeze(['interview1', 'interview2', 'placeholderfirst', 'lift', 'skip']);

export const BASE_PNGS = Object.freeze(Object.fromEntries(Object.entries(CARD_PNGS).filter(([k]) => !OPTIONAL_KEYS.includes(k))));

// A fake image per optional key: a tiny base64 body and a fixed hash, so a test can build the URL.
const fake = (hash) => Object.freeze({ hash, base64: 'iVBORw0KGgo=', type: 'image/png', ext: 'png' });
export const FAKE_PNGS = Object.freeze({
  interview1: fake('11111111'),
  interview2: fake('22222222'),
  placeholderfirst: fake('33333333'),
  lift: fake('44444444'),
  skip: fake('55555555'),
});

export const withCards = (...keys) => Object.freeze({ ...BASE_PNGS, ...Object.fromEntries(keys.map((k) => [k, FAKE_PNGS[k]])) });

// A fake designed card for sf24, the catalogue entry that keeps its card words. The real CARD_PNGS holds no
// designed card today, so a test of the designed-card path gives sf24 this one. The base64 opens with a JPEG's
// first bytes.
export const FAKE_DESIGNED_SF24 = Object.freeze({ hash: '66666666', base64: '/9j/4AAQ', type: 'image/jpeg', ext: 'jpg' });
export const WITH_DESIGNED = Object.freeze({ ...BASE_PNGS, sf24: FAKE_DESIGNED_SF24 });
