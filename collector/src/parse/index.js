// The parsers by name, as the source register names them.
import { parse as hz19 } from './hz19.js';
import { parse as foopee } from './foopee.js';
import { tribe, mlb, alamo } from './feeds.js';
import { parse as ical } from './ical.js';
import { parse as jsonld } from './jsonld.js';
import { parse as links } from './links.js';
import { parse as sfpl } from './sfpl.js';
import { list as tmlist, item as tmevent } from './tmevent.js';
import { parse as ape } from './ape.js';
import { parse as roxie } from './roxie.js';
import { parse as seetickets } from './seetickets.js';

import { tidyItems } from './common.js';

// Every parser's items pass one shared step (common.js, tidyItems): no tickets or vouchers, no place name in titles.
const tidied = (parse) => (body, ctx) => {
  const out = parse(body, ctx);
  return out && Array.isArray(out.items) ? { ...out, items: tidyItems(out.items, ctx.source) } : out;
};

export const PARSERS = Object.freeze(Object.fromEntries(Object.entries({ hz19, foopee, tribe, mlb, alamo, ical, jsonld, links, sfpl, tmlist, tmevent, ape, roxie, seetickets }).map(([k, f]) => [k, tidied(f)])));
