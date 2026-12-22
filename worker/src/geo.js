// Distance on the globe. Matching (travel.js) and the city lookup (cities.js) both read it.

const EARTH_RADIUS_KM = 6371.0088;
const RAD = Math.PI / 180;

// Great-circle distance in kilometres (the haversine formula).
export function distanceKm(from, to) {
  const dLat = (to.latitude - from.latitude) * RAD;
  const dLon = (to.longitude - from.longitude) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(from.latitude * RAD) * Math.cos(to.latitude * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}
