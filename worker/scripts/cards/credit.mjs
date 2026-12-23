// The name a photo's credit shows. Photo lists often hold the address of an image server, which tells a person nothing.
// No imports, so the collector Worker can use it too.

// Image servers that belong to one listing site.
const SITES = [
  [/(^|\.)evbuc\.com$/, 'Eventbrite'],
  [/(^|\.)ticketweb\.com$/, 'Ticketweb'],
  [/(^|\.)lumacdn\.com$/, 'Luma'],
  [/(^|\.)funcheap\.com$/, 'Funcheap'],
  [/(^|\.)dice-media\.imgix\.net$/, 'DICE'],
  [/(^|\.)feverup\.com$/, 'Fever'],
];
// Image servers that many sites rent. The event's own page names the site.
const RENTED = /(^|\.)(squarespace(-cdn)?\.com|website-files\.com|shopify\.com|cloudinary\.com|imgix\.net|cloudfront\.net|amazonaws\.com|svdcdn\.com|wixstatic\.com|prismic\.io|sanity\.io|b-cdn\.net|azureedge\.net|wp\.com|cdn-website\.com|taposapp\.com|tickettailorassets\.com|savoysystems\.co\.uk|ctfassets\.net|googleusercontent\.com)$/;

const hostOf = (link) => {
  try {
    return new URL(link).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const siteName = (host) => SITES.find(([at]) => at.test(host))?.[1] ?? host.replace(/^(www\d*|cdn|img(-assets)?|images?|media|static\d*|assets(-cdn)?|uploads)\.(?=[^.]+\.)/, '');

// source: a name with its licence, or a host name. link: the event's own page.
export function creditName(source, link) {
  const name = String(source ?? '').replace(/^(stock image, )?(?:photo:\s*)+/i, '$1').trim();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(name)) return name;
  const host = name.toLowerCase();
  if (SITES.every(([at]) => !at.test(host)) && RENTED.test(host)) return siteName(hostOf(link));
  return siteName(host);
}
