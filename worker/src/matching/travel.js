// Travel time as the design describes it: the straight-line distance from where the person will be to the
// map location, times a detour factor, at a speed for the transport mode. It needs no outside service, so
// the person's location stays inside Whim. It is wrong where water or a hill blocks the direct line.
// Public transport has its own speeds per city (publicTransport in src/cities.js).
import { DETOUR_FACTOR, TRANSPORT } from './provisional.js';
import { cityByKey } from '../cities.js';
import { distanceKm } from '../geo.js';

export { distanceKm };

// Hours for a distance by public transport in one city: each band of the distance at its own speed.
function publicTransportHours(km, pt) {
  const distance = km * pt.detourFactor;
  let hours = 0;
  let done = 0;
  for (const band of pt.bands) {
    if (distance <= done) break;
    const to = Math.min(distance, band.upToKm);
    hours += (to - done) / band.kmPerHour;
    done = to;
  }
  return hours;
}

// Whole minutes for one trip, rounded up. city is the key of the request's city, which public transport needs.
export function travelMinutes(from, to, transport, city) {
  if (transport === 'public_transport') {
    const c = cityByKey(city);
    if (c === null) throw new Error(`travelMinutes needs a city for public transport, got ${JSON.stringify(city)}`);
    return Math.ceil(publicTransportHours(distanceKm(from, to), c.publicTransport) * 60 + c.publicTransport.waitMinutes);
  }
  const mode = TRANSPORT[transport];
  const minutes = ((distanceKm(from, to) * DETOUR_FACTOR) / mode.kmPerHour) * 60 + mode.waitMinutes;
  return Math.ceil(minutes);
}
