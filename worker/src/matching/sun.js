// Sunrise and sunset from the map location and the date, worked out in code with no outside service.
// The method is the sunrise equation (NOAA's simplified form): the sun's mean anomaly, its ecliptic
// longitude and declination, then the hour angle at which the sun's centre is 0.833 degrees below the
// horizon. The error is about one minute at the latitude of San Francisco.

const RAD = Math.PI / 180;
const J2000 = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const DAY_MS = 86_400_000;

const sinD = (deg) => Math.sin(deg * RAD);
const cosD = (deg) => Math.cos(deg * RAD);

// { sunrise, sunset } in milliseconds for the local date at a place, or null on a day with no sunrise or
// no sunset (polar day or night). Longitude is east positive.
export function sunTimes(date, latitude, longitude) {
  const [y, m, d] = date.split('-').map(Number);
  const jdMidnight = Date.UTC(y, m - 1, d) / DAY_MS + UNIX_EPOCH_JD;
  const n = Math.ceil(jdMidnight - J2000 + 0.0008);
  const meanSolarTime = n - longitude / 360;
  const anomaly = (357.5291 + 0.98560028 * meanSolarTime) % 360;
  const centre = 1.9148 * sinD(anomaly) + 0.02 * sinD(2 * anomaly) + 0.0003 * sinD(3 * anomaly);
  const eclipticLongitude = (anomaly + centre + 180 + 102.9372) % 360;
  const transit = J2000 + meanSolarTime + 0.0053 * sinD(anomaly) - 0.0069 * sinD(2 * eclipticLongitude);
  const sinDeclination = sinD(eclipticLongitude) * sinD(23.4397);
  const cosDeclination = Math.cos(Math.asin(sinDeclination));
  const cosHourAngle = (sinD(-0.833) - sinD(latitude) * sinDeclination) / (cosD(latitude) * cosDeclination);
  if (cosHourAngle < -1 || cosHourAngle > 1) return null;
  const hourAngle = Math.acos(cosHourAngle) / RAD;
  const toMs = (jd) => Math.round((jd - UNIX_EPOCH_JD) * DAY_MS);
  return { sunrise: toMs(transit - hourAngle / 360), sunset: toMs(transit + hourAngle / 360) };
}
