#!/usr/bin/env python3
"""Shared page reader for every collecting agent. One place holds the rules.

  python3 <repo>/collecting/scripts/fetch.py URL --out raw/<slug>/<file>

Run it from the working folder. The pages (--out), the pause locks, the robots.txt copies, the
fetch log and the blocked list live under that folder, in work/fetch/. The sites that refused readers
in the 10 December 2026 run are listed in collecting/state/blocked.json, and every run starts from
that list, so a blocked site stays blocked in a new working folder.

Exit codes: 0 saved, 3 robots.txt forbids it or could not be read, 4 host is blocked, 5 host asked us
to slow down (try other hosts, come back after the time printed), 6 other failure.

What it enforces:
- one fixed user agent, never changed
- robots.txt for the host, read with robots.py (RFC 9309) and kept for 24 hours
- robots.txt that answers 5xx or does not answer: the site is forbidden until it can be read. A saved
  copy, even one older than 24 hours, is used instead when there is one. 429: the host rests. Any other
  4xx, 401 and 403 included: no rules (RFC 9309). A robots.txt reply that is a bot check blocks the site.
- a pause between requests to one host, shared by all agents through a lock file. A Crawl-delay
  in robots.txt that is longer than the pause replaces it.
- HTTP 429 or 503: wait as long as Retry-After says (at least 60 s), three tries, then a 30 minute rest.
  When the host asks for more than 600 s, or a Crawl-delay asks for a longer wait, the host rests
  until that time and nothing is tried now.
- HTTP 401, 403 or a bot-check page: the host goes on the blocked list for everyone, for good
"""
import argparse, email.utils, fcntl, json, os, re, subprocess, sys, time
from datetime import timezone
from urllib.parse import urlsplit

import robots  # robots.py, next to this script

HERE = os.getcwd()  # the working folder
STATE = os.path.join(HERE, 'work', 'fetch')
SEED_BLOCKED = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'state', 'blocked.json')
UA = 'Mozilla/5.0 (compatible; activity-collector/0.1)'
PAUSE = {'eventbrite.com': 4.0, 'evbuc.com': 4.0}
DEFAULT_PAUSE = 1.2
ROBOTS_MAX_AGE = 24 * 3600  # a saved robots.txt is read again after this many seconds
MIN_WAIT = 60               # the shortest wait after a 429 or 503
MAX_WAIT = 600              # the longest wait this script sleeps. A longer one rests the host
REST = 1800                 # the rest after three slow replies
BOT_MARKS = ('Just a moment...', 'cf-chl-', 'Vercel Security Checkpoint', 'verify you are human',
             'Verify you are human', 'Sucuri WebSite Firewall', 'px-captcha',
             'Access to this page has been denied', 'Pardon Our Interruption', 'unusual traffic',
             'captcha-delivery')  # DataDome's challenge page (tixr.com, 13 December 2026)
# A CAPTCHA widget also sits on ordinary pages (a contact form, a "not found" page), so by itself it
# marks a block only on a short reply. The first version blocked two sites on a 404 page with such a form.
WEAK_MARKS = ('g-recaptcha', 'h-captcha')


# Endings that belong to a registry, not to one site: example.co.uk is a site, co.uk is not.
# Without this list a block on one .co.uk host blocked every .co.uk host and shared one pause lock.
SHARED_ENDINGS = {
    'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'net.uk', 'nhs.uk', 'sch.uk', 'police.uk',
    'com.au', 'net.au', 'org.au', 'co.nz', 'org.nz', 'co.jp', 'co.za', 'com.br', 'com.mx', 'co.in',
}


def site(host):
    host = host.lower().split(':')[0]
    parts = host.split('.')
    if len(parts) > 2 and '.'.join(parts[-2:]) in SHARED_ENDINGS:
        return '.'.join(parts[-3:])
    return '.'.join(parts[-2:]) if len(parts) > 2 else host


def load(name, default):
    try:
        with open(os.path.join(STATE, name)) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def load_blocked():
    """The blocked sites kept in the repo, plus those this working folder added."""
    try:
        with open(SEED_BLOCKED) as f:
            seed = json.load(f)
    except (OSError, ValueError):
        seed = {}
    seed.update(load('blocked.json', {}))
    return seed


def save(name, value):
    tmp = os.path.join(STATE, name + '.%d.tmp' % os.getpid())
    with open(tmp, 'w') as f:
        json.dump(value, f, indent=1, sort_keys=True)
    os.replace(tmp, os.path.join(STATE, name))


def log(entry):
    entry['at'] = time.strftime('%Y-%m-%dT%H:%M:%S')
    with open(os.path.join(STATE, 'log.jsonl'), 'a') as f:
        f.write(json.dumps(entry) + '\n')


def curl(url, out, hdr):
    cmd = ['curl', '-sS', '-L', '--max-redirs', '5', '--max-time', '40', '--compressed', '-A', UA,
           '-D', hdr, '-o', out, '-w', '%{http_code} %{url_effective}', url]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        return 0, url, r.stderr.strip()[:200]
    code, _, final = r.stdout.partition(' ')
    return int(code or 0), final or url, ''


class Rest(Exception):
    """The host must not be asked again before the time until."""

    def __init__(self, until, why):
        Exception.__init__(self, why)
        self.until, self.why = until, why


def retry_after(headers, now):
    """Seconds the last reply asks us to wait, from its Retry-After header, or None.
    The value is a number of seconds or an HTTP date. A date in the past gives 0."""
    value = None
    for line in headers.splitlines():
        if line.startswith('HTTP/'):
            value = None  # a new reply: the header file holds every reply of a redirect chain
        elif line.lower().startswith('retry-after:'):
            value = line.split(':', 1)[1].strip()
    if not value:
        return None
    if value.isdigit():
        return int(value)
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return None
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)  # an HTTP date is in GMT
    return max(0, when.timestamp() - now)


def slow_plan(asked, attempt, now):
    """What to do after a 429 or 503. Returns ('sleep', seconds) or ('rest', until).
    asked is the Retry-After wait in seconds or None. attempt counts from 0."""
    wait = max(MIN_WAIT if asked is None else asked, MIN_WAIT)
    if wait > MAX_WAIT:
        return 'rest', now + wait
    if attempt < 2:
        return 'sleep', wait
    return 'rest', now + REST


def pause_for(key, crawl_delay):
    """The pause between requests to one host: the configured pause, or a longer Crawl-delay."""
    return max(PAUSE.get(key, DEFAULT_PAUSE), crawl_delay or 0)


def robots_reply(code, body):
    """What a reply for robots.txt means. Returns one of:
    blocked (a bot check), rate (429), rules (a file to read), none (no rules apply)
    or unreachable (5xx, no answer, or a reply that is none of these).
    Any other 4xx, 401 and 403 included, means no rules, as RFC 9309 section 2.3.1.3 and Google read it.
    Storage hosts (Amazon S3, CloudFront) answer 403 for a robots.txt that does not exist. Before
    13 December 2026 a 401 or 403 blocked the site."""
    if any(m in body for m in BOT_MARKS):
        return 'blocked'  # a bot check is a refusal, whatever the code
    if code == 429:
        return 'rate'
    if 200 <= code < 300:
        return 'none' if '<html' in body[:500].lower() else 'rules'
    if 400 <= code < 500:
        return 'none'  # RFC 9309 section 2.3.1.3: the file is unavailable, so nothing is forbidden
    return 'unreachable'  # RFC 9309 section 2.3.1.4: assume complete disallow


def robots_stale(saved_at, now):
    return now - saved_at > ROBOTS_MAX_AGE


def when(t):
    return time.strftime('%Y-%m-%d %H:%M', time.localtime(t))


def paced(key, fn, pause):
    """Runs fn while holding the host's lock, after the host's pause has passed.
    Raises Rest when the pause still to run is longer than MAX_WAIT."""
    path = os.path.join(STATE, 'locks', key + '.lock')
    with open(path, 'a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        lock.seek(0)
        try:
            last = float(lock.read().strip() or 0)
        except ValueError:
            last = 0
        wait = last + pause - time.time()
        if wait > MAX_WAIT:
            raise Rest(last + pause, 'Crawl-delay of %g seconds' % pause)
        if wait > 0:
            time.sleep(wait)
        try:
            return fn()
        finally:
            lock.seek(0); lock.truncate(); lock.write(str(time.time())); lock.flush()


def robots_ok(parts, key, url):
    """Returns (state, why, rules). state is ok, robots, blocked, rate or unreadable."""
    path = os.path.join(STATE, 'robots', parts.netloc.lower() + '.txt')
    robots_url = '%s://%s/robots.txt' % (parts.scheme, parts.netloc)
    have = os.path.exists(path)
    if not have or robots_stale(os.path.getmtime(path), time.time()):
        new, hdr = path + '.new', path + '.hdr'
        delay = robots.read(path).crawl_delay if have else None
        code, _, err = paced(key, lambda: curl(robots_url, new, hdr), pause_for(key, delay))
        body = open(new, errors='ignore').read() if os.path.exists(new) else ''
        kind = robots_reply(code, body)
        if kind == 'rules':
            os.replace(new, path)
        else:
            if os.path.exists(new):
                os.remove(new)
            if kind == 'blocked':
                return 'blocked', 'robots.txt answered %s or a bot check' % code, None
            if kind == 'rate':
                return 'rate', 'robots.txt answered 429', None
            if kind == 'none':
                open(path, 'w').write('')  # no robots file: nothing is forbidden
            elif not have:
                why = 'HTTP %s' % code if code else (err or 'no answer')
                log({'url': url, 'result': 'robots-unreachable', 'code': code, 'err': err})
                return 'unreadable', why, None
            else:
                log({'url': robots_url, 'result': 'robots-kept', 'code': code, 'err': err,
                     'saved': when(os.path.getmtime(path))})
    rules = robots.read(path)
    target = parts.path or '/'
    if parts.query:
        target += '?' + parts.query
    if rules.allowed(target):
        return 'ok', '', rules
    return 'robots', 'robots.txt forbids this path', rules


def rest_host(key, until):
    rest = load('resting.json', {})
    rest[key] = max(rest.get(key, 0), until)
    save('resting.json', rest)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('url'); ap.add_argument('--out', required=True)
    a = ap.parse_args()
    for d in ('locks', 'robots'):
        os.makedirs(os.path.join(STATE, d), exist_ok=True)
    out = a.out if os.path.isabs(a.out) else os.path.join(HERE, a.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    parts = urlsplit(a.url)
    if parts.scheme not in ('http', 'https') or not parts.netloc:
        print('FAIL not a web address'); return 6
    key = site(parts.netloc)

    blocked = load_blocked()
    if key in blocked:
        print('BLOCKED %s: %s' % (key, blocked[key])); return 4
    rest = load('resting.json', {})
    if rest.get(key, 0) > time.time():
        print('RATE %s rests until %s' % (key, when(rest[key]))); return 5

    try:
        state, why, rules = robots_ok(parts, key, a.url)
    except Rest as r:
        rest_host(key, r.until)
        print('RATE %s rests until %s (%s)' % (key, when(r.until), r.why)); return 5
    if state == 'blocked':
        blocked = load_blocked(); blocked[key] = why; save('blocked.json', blocked)
        log({'url': a.url, 'result': 'blocked', 'why': why}); print('BLOCKED %s: %s' % (key, why)); return 4
    if state == 'rate':
        rest_host(key, time.time() + REST)
        print('RATE %s rests 30 minutes' % key); return 5
    if state == 'unreadable':
        print('ROBOTS robots.txt for %s could not be read (%s). The site is treated as forbidden for now.'
              ' Try again later.' % (parts.netloc, why)); return 3
    if state == 'robots':
        log({'url': a.url, 'result': 'robots'}); print('ROBOTS %s' % why); return 3

    pause = pause_for(key, rules.crawl_delay)
    if pause > pause_for(key, None):
        log({'url': '%s://%s/robots.txt' % (parts.scheme, parts.netloc), 'result': 'crawl-delay', 'pause': pause})
    hdr = out + '.hdr'
    for attempt in range(3):
        try:
            code, final, err = paced(key, lambda: curl(a.url, out, hdr), pause)
        except Rest as r:
            rest_host(key, r.until)
            print('RATE %s rests until %s (%s)' % (key, when(r.until), r.why)); return 5
        body = open(out, errors='ignore').read(200000) if os.path.exists(out) else ''
        bot = next((m for m in BOT_MARKS if m in body), None)
        if not bot and len(body) < 6000 and code != 404:
            bot = next((m for m in WEAK_MARKS if m in body), None)
        if code in (401, 403) or (bot and code != 200) or (bot and len(body) < 20000):
            why = 'HTTP %s%s' % (code, ', bot check (%s)' % bot if bot else '')
            blocked = load_blocked(); blocked[key] = why; save('blocked.json', blocked)
            log({'url': a.url, 'result': 'blocked', 'why': why})
            if os.path.exists(out): os.remove(out)
            print('BLOCKED %s: %s' % (key, why)); return 4
        if code in (429, 503):
            headers = open(hdr, errors='ignore').read() if os.path.exists(hdr) else ''
            asked = retry_after(headers, time.time())
            plan, value = slow_plan(asked, attempt, time.time())
            log({'url': a.url, 'result': 'slow', 'code': code, 'asked': asked,
                 'wait': value if plan == 'sleep' else None, 'rest_until': when(value) if plan == 'rest' else None})
            if plan == 'sleep':
                time.sleep(value); continue
            rest_host(key, value)
            if os.path.exists(out): os.remove(out)
            if asked is not None and asked > MAX_WAIT:
                print('RATE %s asked for a wait of %d seconds and rests until %s' % (key, asked, when(value))); return 5
            print('RATE %s rests 30 minutes, until %s' % (key, when(value))); return 5
        if code == 200:
            log({'url': a.url, 'result': 'ok', 'bytes': os.path.getsize(out), 'out': os.path.relpath(out, HERE)})
            print('OK 200 %d bytes %s%s' % (os.path.getsize(out), os.path.relpath(out, HERE),
                                           '' if final == a.url else ' (ended at %s)' % final)); return 0
        log({'url': a.url, 'result': 'fail', 'code': code, 'err': err})
        if os.path.exists(out): os.remove(out)
        print('FAIL HTTP %s %s' % (code, err)); return 6
    return 6


if __name__ == '__main__':
    sys.exit(main())
