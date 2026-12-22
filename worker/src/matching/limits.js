// Hard limits that one request sets (design, "Reach and cost" under "Filters", and "What Muse sends with a request").
// They remove activities and never change a score:
// - a distance limit the person stated (the max_distance_km input), tested against the distance by street;
// - the follow-up "cheaper": the new pick must have a known price below the earlier pick's price;
// - the follow-up "closer": the new pick must be nearer to where the person will be than the earlier pick.
// A follow-up also leaves out the earlier pick's own activity, so the same pick never comes back.
// mcp.js reads the inputs and the earlier pick, and pickActivity (index.js) calls limitFor for each activity.
import { distanceKm } from '../geo.js';
import { DETOUR_FACTOR } from './provisional.js';

export const NO_LIMITS = Object.freeze({ maxDistanceKm: null, priceBelowCents: null, closerThanKm: null, excludeActivityId: null });

// The limits of one request. maxDistanceKm: the stated limit in kilometres, or null. change: 'cheaper', 'closer' or
// null. earlier: the pick the follow-up refers to, as readEarlierPick in records.js returns it, or null. inputs: the
// request's inputs (requestInputsFor), for the city and the start point.
// An earlier pick from another city, or one that lacks the fact the follow-up needs (a known price for cheaper, a
// map point for closer), sets no limit: the request is answered as normal, without that pick's activity.
// Returns { maxDistanceKm, priceBelowCents, closerThanKm, excludeActivityId }, each null when unset.
export function requestLimits({ maxDistanceKm = null, change = null, earlier = null }, inputs) {
  const limits = { ...NO_LIMITS, maxDistanceKm };
  if (change === null || earlier === null) return limits;
  limits.excludeActivityId = earlier.activityId;
  if (earlier.city !== inputs.city) return limits;
  if (change === 'cheaper' && Number.isInteger(earlier.priceAmount)) limits.priceBelowCents = earlier.priceAmount;
  const point = { latitude: earlier.latitude, longitude: earlier.longitude };
  if (change === 'closer' && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)) limits.closerThanKm = distanceKm(inputs.where, point);
  return limits;
}

// The filter that removes an activity under the request's limits ('recent_pick', 'cost' or 'reach'), or null when
// it passes. limits: requestLimits' answer, or undefined for a request that set none. where: the start point.
// An activity with no known price fails "cheaper", and one with no map point fails any distance limit, because a
// limit the person set must hold.
export function limitFor(activity, limits, where) {
  if (!limits) return null;
  if (limits.excludeActivityId !== null && activity.id === limits.excludeActivityId) return 'recent_pick';
  if (limits.priceBelowCents !== null && !(Number.isInteger(activity.price_amount) && activity.price_amount < limits.priceBelowCents)) return 'cost';
  if (limits.maxDistanceKm === null && limits.closerThanKm === null) return null;
  const point = { latitude: activity.latitude, longitude: activity.longitude };
  if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return 'reach';
  const km = distanceKm(where, point);
  if (limits.maxDistanceKm !== null && km * DETOUR_FACTOR > limits.maxDistanceKm) return 'reach';
  if (limits.closerThanKm !== null && !(km < limits.closerThanKm)) return 'reach';
  return null;
}
