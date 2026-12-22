// Fixed values that index.js and the tests share. They live outside index.js because workerd refuses an entry module
// that exports anything but handlers, classes and functions, and then `wrangler dev` does not start.

// The hostname served by the OAuth provider (a Workers custom domain).
export const OAUTH_HOST = 'whim.finlaycrasnier.com';

// A log entry expires 90 days after it is written, so the log cannot grow without limit and
// Whim keeps no record of a person's calls for longer than it needs.
export const LOG_TTL_SECONDS = 90 * 24 * 60 * 60;
