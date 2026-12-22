#!/usr/bin/env python3
"""Saves each event's photo from the address collecting stored, and writes the manifest the card builder reads.

  python3 <repo>/collecting/scripts/photos.py run [--limit N] [--only ID,ID] [--retry-failed] [--cache DIR] [--city SLUG]
  python3 <repo>/collecting/scripts/photos.py plan          # the drops and the hosts, with no request
  python3 <repo>/collecting/scripts/photos.py manifest      # writes the manifest again from the saved files

--city (default san_francisco) picks the city's files: for Watford the inputs are watford-records.json and
watford-collected-records.json, the manifest is watford-photos.json, and the images go to
collecting/cache/watford/photos (with their own state file), so no city touches another's files.

Run it from a working folder, as fetch.py runs. The robots.txt copies, the pause locks, the fetch log and
the working blocked list live under work/fetch/ in that folder and are shared with fetch.py. The images go
to collecting/cache/photos/<record id>.<ext> in the repo (gitignored) unless --cache names another folder.
The manifest goes to planning/data/sf-photos.json (not in the public repo).

Inputs: planning/data/sf-collected-records.json and planning/data/sf-records.json. Only the stored `photo`
address is used. This script does not look for a previous year's page.

Drops before any request (the card photo plan, section 1):
- not a web address (a local path)
- a ticket page: any Veezi /purchase or /ticketing/selecttickets address is never opened
- a logo, an icon or a generic category image, by the words in the address
- a shared image: one address used by records with SHARED_TITLES or more different titles
- a site on the blocked list (collecting/state/blocked.json plus work/fetch/blocked.json)
- a path that the host's robots.txt refuses, read with robots.py through fetch.py
Drops after the download: not an image, a vector image, over 10 MB, under 400 px on the short side.

Requests follow fetch.py's rules and use its code: the same user agent, robots.txt for every host and every
redirect hop, one request at a time per site with fetch.py's pause (4 s for Eventbrite, else 1.2 s or a
longer Crawl-delay), and on HTTP 429 or 503 the Retry-After wait, three tries, then a rest. A bot check
blocks the site for good, as in fetch.py. A 401 or 403 on one image fails that image only, because image
hosts refuse single files (an expired signed address, a private file). Three in a row from one site with
no success between them block the site, as fetch.py would.

Resume: a record whose file is already saved is skipped. A permanent failure (404, not an image, too small)
is remembered in collecting/cache/photos-state.json and not asked again unless --retry-failed is given.
Failures that may pass later (no answer, 5xx, a resting host) are tried again on the next run.

Kind: each saved image is `photo` or `flyer` (mostly text, such as a poster). textcover.swift measures the
text with macOS Vision text recognition, on this Mac and for free. kind_of() holds the rule.
"""
import argparse, glob, hashlib, json, os, re, shutil, subprocess, sys, threading, time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import parse_qs, unquote, urljoin, urlsplit

sys.dont_write_bytecode = True
SCRIPTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPTS)
import cities  # noqa: E402
import fetch  # noqa: E402  fetch.py, next to this script: the reading rules

REPO = os.path.dirname(os.path.dirname(SCRIPTS))
DATA = os.path.join(REPO, 'planning', 'data')
CACHE_ROOT = os.path.join(REPO, 'collecting', 'cache')
INPUTS = []
MANIFEST = ''
CITY = None


def configure(city):
    """Points this module at one city: its input files, its manifest and its image folder."""
    global INPUTS, MANIFEST, CACHE_ROOT, CITY
    CITY = city
    INPUTS = [os.path.join(DATA, name) for name in city.photo_inputs()]
    MANIFEST = os.path.join(DATA, city.photo_manifest())
    base = os.path.join(REPO, 'collecting', 'cache')
    CACHE_ROOT = base if city.slug == cities.DEFAULT_CITY else os.path.join(base, city.prefix)


configure(cities.get(cities.DEFAULT_CITY))
SWIFT = os.path.join(SCRIPTS, 'textcover.swift')

CAP = 10 * 1024 * 1024   # the largest file we save
MIN_SIDE = 400           # the shortest side a card photo may have, in pixels
SHARED_TITLES = 4        # an address used by records with this many different titles is a shared image
WORKERS = 8              # sites read at the same time. Each site has one request at a time
MAX_HOPS = 5             # redirects followed, each checked against robots.txt
BLOCK_AFTER = 3          # 401 or 403 replies in a row from one site that block the site
FLYER_COVER = 0.04       # text boxes cover this share of the image or more: a flyer
FLYER_CHARS = 200        # or this many recognised characters, however small the text
ACCEPT = 'image/jpeg,image/png,image/gif;q=0.9,image/*;q=0.5'

# Words in the address that mark a logo, an icon or a library topic image (a category picture shared by
# many events). Checked on the address with percent-escapes decoded twice, lower case.
# "logo" counts as a word (MRT_Logo-FINAL, /logos/, team-logos), at the end of a folder name (/teamlogos/)
# or at the end of a png, svg, webp or gif file name (UCMGnewlogo.png). It does not count inside a word of a jpg name: pantologo.jpg is a show banner.
LOGO = re.compile(r'(?<![a-z])logos?(?![a-z])|[a-z]logos?(?:/|\.(?:png|svg|webp|gif)\b)|favicon|(?<![a-z])icons?(?![a-z])'
                  r'|apple-touch|sprite|placeholder|/topics/')
TICKET = re.compile(r'/purchase(?:[/?#]|$)|/ticketing/selecttickets', re.I)

# Outcomes. A reason in PERMANENT is not asked again without --retry-failed.
PERMANENT = {'HTTP 404', 'HTTP 410', 'not an image', 'vector image', 'over 10 MB', 'too small',
             'too many redirects', 'redirect to a ticket page', 'unreadable image'}

DROP_STOPS = {'blocked host'}

_state_lock = threading.Lock()


def say(*parts):
    print(*parts, flush=True)


# ---------------------------------------------------------------- records and drops

def load_records(paths=None):
    out = []
    for path in (INPUTS if paths is None else paths):
        if paths is None and not os.path.exists(path):  # a city's collected file does not exist before its first load
            say('input not found, skipped: %s' % os.path.relpath(path, REPO))
            continue
        with open(path, encoding='utf-8') as f:
            out.extend(json.load(f)['records'])
    return out


def clean_address(url):
    """The stored address in the form a browser would request. Two fixes, no new source:
    - "&amp;" left from the page's HTML is decoded (sfpl.org addresses).
    - a Next.js image proxy (/_next/image?url=...) gives the image address it wraps, on its own host
      (www.eventbrite.com wraps img.evbuc.com and answers 400 to a plain request)."""
    url = url.strip().replace('&amp;', '&')
    parts = urlsplit(url)
    if parts.path.endswith('/_next/image'):
        inner = parse_qs(parts.query).get('url', [''])[0]
        if urlsplit(inner).scheme in ('http', 'https'):
            return inner
    return url


def norm_title(t):
    return re.sub(r'[^a-z0-9]+', ' ', (t or '').lower()).strip()


def shared_addresses(records):
    """Addresses used by records with SHARED_TITLES or more different titles: a site-wide or team image."""
    titles = defaultdict(set)
    for r in records:
        if r.get('photo'):
            titles[clean_address(r['photo'])].add(norm_title(r.get('title')))
    return {u for u, t in titles.items() if len(t) >= SHARED_TITLES}


def is_logo(url):
    return bool(LOGO.search(unquote(unquote(url)).lower()))


def is_ticket_page(url):
    return bool(TICKET.search(urlsplit(url).path))


def first_drop(url, shared, blocked):
    """The reason to drop an address before any request, or None."""
    parts = urlsplit(url)
    if parts.scheme not in ('http', 'https') or not parts.netloc:
        return 'not a web address'
    if is_ticket_page(url):
        return 'ticket page'
    if is_logo(url):
        return 'logo, icon or category image'
    if url in shared:
        return 'shared image'
    if fetch.site(parts.netloc) in blocked:
        return 'blocked host'
    return None


# ---------------------------------------------------------------- image files

def sniff(head):
    """The file extension for the first bytes of a file, or None when it is not a raster image.
    Returns 'svg' for a vector image."""
    if head[:3] == b'\xff\xd8\xff':
        return 'jpg'
    if head[:8] == b'\x89PNG\r\n\x1a\n':
        return 'png'
    if head[:6] in (b'GIF87a', b'GIF89a'):
        return 'gif'
    if head[:4] == b'RIFF' and head[8:12] == b'WEBP':
        return 'webp'
    if head[4:8] == b'ftyp':
        brand = head[8:12]
        if brand in (b'avif', b'avis'):
            return 'avif'
        if brand in (b'heic', b'heix', b'mif1', b'msf1', b'hevc'):
            return 'heic'
    text = head[:512].lstrip().lower()
    if text.startswith(b'<svg') or (text.startswith(b'<?xml') and b'<svg' in head[:2048].lower()):
        return 'svg'
    return None


def kind_of(m):
    """photo or flyer from textcover's measure. A flyer is mostly text: a poster, a programme graphic.
    Calibrated by eye on samples (see the iteration record). A photo taken as a flyer is shown whole on a
    blurred copy of itself, which still looks right. A flyer taken as a photo is cropped and loses text, so
    the rule leans to flyer."""
    cover, chars = m.get('cover', 0), m.get('chars', 0)
    if cover >= FLYER_COVER or chars >= FLYER_CHARS:
        return 'flyer'
    return 'photo'


def saved_file(cache, rid):
    hits = [p for p in glob.glob(os.path.join(cache, glob.escape(rid) + '.*')) if not p.endswith('.part')]
    return hits[0] if hits else None


# ---------------------------------------------------------------- state

def state_path(cache):
    return os.path.join(os.path.dirname(cache.rstrip('/')), 'photos-state.json')


def load_state(cache):
    try:
        with open(state_path(cache)) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {'urls': {}, 'measures': {}}


def save_state(cache, st):
    path = state_path(cache)
    tmp = path + '.tmp'
    with _state_lock:
        with open(tmp, 'w') as f:
            json.dump(st, f, indent=1, sort_keys=True)
        os.replace(tmp, path)


# ---------------------------------------------------------------- requests

def headers_of_last_reply(text):
    """The header lines of the last reply in a curl -D file."""
    block = []
    for line in text.splitlines():
        if line.startswith('HTTP/'):
            block = []
        elif ':' in line:
            k, v = line.split(':', 1)
            block.append((k.strip().lower(), v.strip()))
    return dict(block)


def curl_image(url, out, hdr):
    """One request with no redirect followed. Returns (code, curl exit code, error)."""
    cmd = ['curl', '-sS', '--max-time', '60', '--max-filesize', str(CAP), '-A', fetch.UA,
           '-H', 'Accept: ' + ACCEPT, '-D', hdr, '-o', out, '-w', '%{http_code} %{url_effective}', url]
    r = subprocess.run(cmd, capture_output=True, text=True)
    code = r.stdout.partition(' ')[0]
    return int(code) if code.isdigit() else 0, r.returncode, r.stderr.strip()[:200]


class Site:
    """Run state for one site: 401/403 replies in a row, and whether the site rests or is blocked now."""

    def __init__(self):
        self.refused = 0
        self.stop = None  # a reason every later image of this site fails with in this run


def mark_blocked(key, why):
    with _state_lock:
        blocked = fetch.load_blocked()
        blocked[key] = why
        fetch.save('blocked.json', blocked)
        fetch.log({'url': key, 'result': 'blocked', 'why': why})


def rest(key, until):
    with _state_lock:
        fetch.rest_host(key, until)


def download(url, part, sites):
    """Downloads one image under fetch.py's rules. Returns (outcome, reason, ext).
    outcome is saved, dropped or failed. part is the file path to write."""
    hdr = part + '.hdr'
    current = url
    try:
        for hop in range(MAX_HOPS + 1):
            parts = urlsplit(current)
            if parts.scheme not in ('http', 'https') or not parts.netloc:
                return 'failed', 'redirect to a non-web address', None
            if is_ticket_page(current):
                return 'dropped', 'redirect to a ticket page', None
            key = fetch.site(parts.netloc)
            s = sites[key]
            if s.stop:
                return ('dropped' if s.stop in DROP_STOPS else 'failed'), s.stop, None
            if key in fetch.load_blocked():
                s.stop = 'blocked host'
                return 'dropped', 'blocked host', None
            resting = fetch.load('resting.json', {}).get(key, 0)
            if resting > time.time():
                s.stop = 'host resting'
                return 'failed', 'host resting', None
            try:
                st, why, rules = fetch.robots_ok(parts, key, current)
            except fetch.Rest as r:
                rest(key, r.until); s.stop = 'host resting'
                return 'failed', 'host resting', None
            if st == 'robots':
                with _state_lock:
                    fetch.log({'url': current, 'result': 'robots'})
                return 'dropped', 'robots.txt refuses', None
            if st == 'blocked':  # robots.txt answered with a bot check
                mark_blocked(key, why); s.stop = 'blocked host'
                return 'dropped', 'blocked host', None
            if st == 'rate':
                rest(key, time.time() + fetch.REST); s.stop = 'host resting'
                return 'failed', 'host resting', None
            if st == 'unreadable':
                s.stop = 'robots.txt unreadable'
                return 'failed', 'robots.txt unreadable', None
            pause = fetch.pause_for(key, rules.crawl_delay)
            for attempt in range(3):
                try:
                    code, rc, err = fetch.paced(key, lambda: curl_image(current, part, hdr), pause)
                except fetch.Rest as r:
                    rest(key, r.until); s.stop = 'host resting'
                    return 'failed', 'host resting', None
                head_text = ''
                if os.path.exists(hdr):
                    with open(hdr, errors='ignore') as f:
                        head_text = f.read()
                if code in (429, 503):
                    asked = fetch.retry_after(head_text, time.time())
                    plan, value = fetch.slow_plan(asked, attempt, time.time())
                    with _state_lock:
                        fetch.log({'url': current, 'result': 'slow', 'code': code, 'asked': asked})
                    if plan == 'sleep':
                        time.sleep(value); continue
                    rest(key, value); s.stop = 'host resting'
                    return 'failed', 'host resting', None
                break
            # curl 8.7 ends an HTTP/2 transfer over the cap with exit 56, not 63, and the same message
            if rc == 63 or 'Maximum file size exceeded' in err or (os.path.exists(part) and os.path.getsize(part) > CAP):
                return 'dropped', 'over 10 MB', None
            if rc != 0:  # a cut transfer: never trust its body
                return 'failed', 'no answer' if code == 0 else 'transfer cut (curl %d)' % rc, None
            heads = headers_of_last_reply(head_text)
            if code in (301, 302, 303, 307, 308) and heads.get('location'):
                current = urljoin(current, heads['location'])
                continue
            with open(part, 'rb') if os.path.exists(part) else open(os.devnull, 'rb') as f:
                head = f.read(4096)
            body = head.decode('latin-1')
            bot = next((m for m in fetch.BOT_MARKS if m in body), None)
            if bot and sniff(head) is None:
                mark_blocked(key, 'HTTP %s, bot check (%s)' % (code, bot)); s.stop = 'blocked host'
                return 'dropped', 'blocked host', None
            if code in (401, 403):
                s.refused += 1
                if s.refused >= BLOCK_AFTER:
                    mark_blocked(key, 'HTTP %s on %d images in a row' % (code, s.refused))
                    s.stop = 'blocked host'
                return 'failed', 'HTTP %s' % code, None
            if code != 200:
                return 'failed', 'HTTP %s' % code, None
            s.refused = 0
            ext = sniff(head)
            if ext is None:
                return 'dropped', 'not an image', None
            if ext == 'svg':
                return 'dropped', 'vector image', None
            with _state_lock:
                fetch.log({'url': current, 'result': 'ok', 'bytes': os.path.getsize(part), 'kind': 'image'})
            return 'saved', '', ext
        return 'failed', 'too many redirects', None
    finally:
        if os.path.exists(hdr):
            os.remove(hdr)


# ---------------------------------------------------------------- measuring

def textcover_binary(cache):
    """Compiles textcover.swift once into the cache folder. Returns the binary path or None."""
    out = os.path.join(os.path.dirname(cache.rstrip('/')), 'bin', 'textcover')
    if os.path.exists(out) and os.path.getmtime(out) >= os.path.getmtime(SWIFT):
        return out
    if not shutil.which('swiftc'):
        return None
    os.makedirs(os.path.dirname(out), exist_ok=True)
    r = subprocess.run(['swiftc', '-O', SWIFT, '-o', out], capture_output=True, text=True)
    if r.returncode != 0:
        say('textcover.swift did not compile:', r.stderr[-500:])
        return None
    return out


def measure(cache, st, ids):
    """Measures the saved files of ids that have no measure for their current size. Updates st."""
    todo = []
    for rid in ids:
        path = saved_file(cache, rid)
        if not path:
            continue
        stamp = os.path.getsize(path)
        m = st['measures'].get(rid)
        if not m or m.get('size') != stamp or m.get('file') != os.path.basename(path):
            todo.append((rid, path, stamp))
    if not todo:
        return True
    binary = textcover_binary(cache)
    if not binary:
        say('macOS Vision is not available (swiftc missing). The images are saved but not measured.')
        return False
    say('measuring %d images with macOS Vision' % len(todo))
    by_path = {p: (rid, stamp) for rid, p, stamp in todo}
    proc = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    feeder = threading.Thread(target=lambda: (proc.stdin.write(''.join(p + '\n' for _, p, _ in todo)), proc.stdin.close()))
    feeder.start()
    done = 0
    for line in proc.stdout:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        rid, stamp = by_path.get(m.get('path'), (None, None))
        if not rid:
            continue
        m['size'] = stamp
        m['file'] = os.path.basename(m.pop('path'))
        st['measures'][rid] = m
        done += 1
        if done % 200 == 0:
            say('  measured %d of %d' % (done, len(todo)))
            save_state(cache, st)
    proc.wait(); feeder.join()
    save_state(cache, st)
    return True


# ---------------------------------------------------------------- the run

def plan(records, blocked=None):
    """Splits the records. Returns (to_fetch: url -> [ids], outcomes: id -> (outcome, reason), urls: id -> url)."""
    blocked = fetch.load_blocked() if blocked is None else blocked
    shared = shared_addresses(records)
    to_fetch, outcomes, urls = defaultdict(list), {}, {}
    for r in records:
        url = r.get('photo')
        if not url:
            outcomes[r['id']] = ('none', 'no photo address')
            continue
        url = clean_address(url)
        urls[r['id']] = url
        why = first_drop(url, shared, blocked)
        if why:
            outcomes[r['id']] = ('dropped', why)
        else:
            to_fetch[url].append(r['id'])
    return to_fetch, outcomes, urls


def run(a):
    cache = a.cache
    os.makedirs(cache, exist_ok=True)
    for d in ('locks', 'robots'):
        os.makedirs(os.path.join(fetch.STATE, d), exist_ok=True)
    records = load_records()
    to_fetch, outcomes, urls = plan(records)
    st = load_state(cache)
    only = set(a.only.split(',')) if a.only else None

    jobs = defaultdict(list)  # site -> [url]
    for url, ids in sorted(to_fetch.items(), key=lambda kv: min(kv[1])):
        if only and not only.intersection(ids):
            continue
        have = [rid for rid in ids if saved_file(cache, rid)]
        if have:  # resume: copy to the others of the same address
            src = saved_file(cache, have[0])
            ext = src.rsplit('.', 1)[1]
            for rid in ids:
                if not saved_file(cache, rid):
                    shutil.copyfile(src, os.path.join(cache, '%s.%s' % (rid, ext)))
            continue
        old = st['urls'].get(url)
        if old and old['outcome'] != 'saved' and old['reason'] in PERMANENT and not a.retry_failed:
            continue
        jobs[fetch.site(urlsplit(url).netloc)].append(url)
    if a.limit:
        kept, n = defaultdict(list), 0
        for key in sorted(jobs, key=lambda k: -len(jobs[k])):
            for url in jobs[key]:
                if n < a.limit:
                    kept[key].append(url); n += 1
        jobs = kept
    total = sum(len(v) for v in jobs.values())
    say('%d addresses to fetch on %d sites' % (total, len(jobs)))

    sites = defaultdict(Site)
    counter = {'n': 0}
    part_dir = os.path.join(cache, '.part')
    os.makedirs(part_dir, exist_ok=True)

    def work(key):
        for url in jobs[key]:
            part = os.path.join(part_dir, hashlib.sha1(url.encode()).hexdigest()[:16] + '.part')
            if os.path.exists(part):
                os.remove(part)
            try:
                outcome, reason, ext = download(url, part, sites)
            except Exception as e:  # one bad address must not stop the run
                outcome, reason, ext = 'failed', 'error: %s' % type(e).__name__, None
            if outcome == 'saved':
                ids = to_fetch[url]
                for rid in ids[1:]:
                    shutil.copyfile(part, os.path.join(cache, '%s.%s' % (rid, ext)))
                os.replace(part, os.path.join(cache, '%s.%s' % (ids[0], ext)))
            elif os.path.exists(part):
                os.remove(part)
            with _state_lock:
                st['urls'][url] = {'outcome': outcome, 'reason': reason, 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
                counter['n'] += 1
                n = counter['n']
            if n % 50 == 0 or n == total:
                say('  %d of %d done (%s: %s %s)' % (n, total, key, outcome, reason))
                save_state(cache, st)

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        list(pool.map(work, sorted(jobs, key=lambda k: -len(jobs[k]))))
    save_state(cache, st)
    if os.path.isdir(part_dir) and not os.listdir(part_dir):
        os.rmdir(part_dir)
    return finish(cache, st, records, to_fetch, outcomes, urls, write=not (a.limit or a.only))


def finish(cache, st, records, to_fetch, outcomes, urls, write=True):
    ids = sorted(rid for v in to_fetch.values() for rid in v)
    measured = measure(cache, st, ids)
    manifest, summary = {}, {'saved': Counter(), 'dropped': Counter(), 'failed': Counter()}
    for rid in ids:
        url = urls[rid]
        path = saved_file(cache, rid)
        if path:
            m = st['measures'].get(rid)
            if not m:
                summary['failed']['not measured'] += 1
                continue
            if m.get('error') and not m.get('width'):
                os.remove(path)
                st['urls'][url] = {'outcome': 'dropped', 'reason': 'unreadable image', 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
                summary['dropped']['unreadable image'] += 1
                continue
            if min(m['width'], m['height']) < MIN_SIDE:
                os.remove(path)
                st['urls'][url] = {'outcome': 'dropped', 'reason': 'too small', 'at': time.strftime('%Y-%m-%dT%H:%M:%S'),
                                   'width': m['width'], 'height': m['height']}
                summary['dropped']['too small'] += 1
                continue
            kind = kind_of(m)
            manifest[rid] = {'file': os.path.basename(path), 'width': m['width'], 'height': m['height'],
                             'kind': kind, 'source': urlsplit(url).netloc.lower()}
            summary['saved'][kind] += 1
            continue
        old = st['urls'].get(url)
        if not old:
            summary['failed']['not tried'] += 1
        else:
            summary['dropped' if old['outcome'] == 'dropped' else 'failed'][old['reason']] += 1
    for rid, (outcome, reason) in outcomes.items():
        if outcome == 'dropped':
            summary['dropped'][reason] += 1
    save_state(cache, st)
    size = sum(os.path.getsize(os.path.join(cache, manifest[r]['file'])) for r in manifest)
    no_address = sum(1 for o, _ in outcomes.values() if o == 'none')
    doc = {'_summary': {
        'records': len(records),
        'with_photo_address': len(records) - no_address,
        'no_photo_address': no_address,
        'saved': dict(sorted(summary['saved'].items())),
        'dropped': dict(sorted(summary['dropped'].items(), key=lambda kv: -kv[1])),
        'failed': dict(sorted(summary['failed'].items(), key=lambda kv: -kv[1])),
        'usable': len(manifest),
        'bytes_saved_usable': size,
        'kind_method': 'macOS Vision text recognition (textcover.swift): flyer when text boxes cover %d%% or more '
                       'of the image or hold %d or more characters' % (FLYER_COVER * 100, FLYER_CHARS),
        'built': time.strftime('%Y-%m-%d'),
    }}
    for rid in sorted(manifest):
        doc[rid] = manifest[rid]
    s = doc['_summary']
    say('saved: %s' % s['saved'])
    say('dropped: %s' % s['dropped'])
    say('failed: %s' % s['failed'])
    say('usable images: %d, %.1f MB' % (len(manifest), size / 1e6))
    if not measured:
        say('not written: the images could not be measured')
        return 1
    if write:
        tmp = MANIFEST + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(doc, f, indent=1, ensure_ascii=False)
            f.write('\n')
        os.replace(tmp, MANIFEST)
        say('wrote %s' % os.path.relpath(MANIFEST, REPO))
    else:
        say('a partial run (--limit or --only): the manifest is not written')
    return 0


def show_plan(a):
    records = load_records()
    to_fetch, outcomes, urls = plan(records)
    drops = Counter(r for o, r in outcomes.values() if o == 'dropped')
    say('%d records, %d with a photo address' % (len(records), len(urls)))
    say('dropped before any request: %s' % dict(drops))
    sites = Counter()
    for url, ids in to_fetch.items():
        sites[fetch.site(urlsplit(url).netloc)] += 1
    say('%d addresses (%d records) to fetch on %d sites' % (len(to_fetch), sum(len(v) for v in to_fetch.values()), len(sites)))
    for key, n in sites.most_common(15):
        say('  %5d %s' % (n, key))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Saves event photos from the stored addresses and writes the city\'s photo manifest in planning/data (sf-photos.json for San Francisco).')
    ap.add_argument('--city', default=cities.DEFAULT_CITY, help='the city (default san_francisco)')
    sub = ap.add_subparsers(dest='cmd')
    r = sub.add_parser('run', help='download, measure and write the manifest')
    r.add_argument('--limit', type=int, default=0, help='fetch at most this many addresses (no manifest is written)')
    r.add_argument('--only', default='', help='comma-separated record ids (no manifest is written)')
    r.add_argument('--retry-failed', action='store_true', help='ask again for addresses that failed for good')
    sub.add_parser('plan', help='print the drops and the sites, with no request')
    m = sub.add_parser('manifest', help='measure the saved files and write the manifest, with no request')
    for p in (r, m):
        p.add_argument('--cache', default=None, help='the folder for the images (default: collecting/cache/photos, or collecting/cache/<prefix>/photos for another city)')
    argv = list(sys.argv[1:] if argv is None else argv)
    city, argv = cities.pop_city(argv)  # --city may stand anywhere on the line
    configure(city)
    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_usage()
        return 2
    if a.cmd == 'plan':
        return show_plan(a)
    a.cache = os.path.abspath(a.cache or os.path.join(CACHE_ROOT, 'photos'))
    if a.cmd == 'manifest':
        os.makedirs(a.cache, exist_ok=True)
        records = load_records()
        to_fetch, outcomes, urls = plan(records)
        return finish(a.cache, load_state(a.cache), records, to_fetch, outcomes, urls)
    return run(a)


if __name__ == '__main__':
    sys.exit(main())
