"""Real data for the weekly writer. Every function returns plain Python data and never raises:
a source that is down comes back empty and is recorded in the status table, so the writer (and the
log) can say exactly what was and was not available. Nothing here invents a value.

Sources, all free except Ticketmaster (key already in the repo's secrets):
  - Ticketmaster Discovery API       concerts, sports, family shows (time, venue, address, price, link)
  - schema.org Event data (JSON-LD)  Tampa Downtown Partnership, Visit Tampa Bay, That's So Tampa
  - RSS feeds                        Tampa Bay Times life and culture, Creative Loafing, That's So Tampa
                                     (somebody else's journalism: used as LEADS with links, never copied)
  - NHL public schedule              Lightning home games
  - Tampa Theatre home page          what is playing
  - weather.py                       National Weather Service forecast and marine forecast, NOAA tides and
                                     water temperature, sun and moon (see that file)
"""

import html as htmllib
import json
import os
import re
import time
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone

import requests

import weather as wx
from topic_filter import as_dict, clean, dicts, first_dict, is_excluded, is_political

try:
    from bs4 import BeautifulSoup
except ImportError:  # the workflow installs it; a local run without it still gets the API sources
    BeautifulSoup = None

BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
}
API_HEADERS = {
    'User-Agent': 'TampaPulseNewsletter/1.0 (+https://www.mytampapulse.com)',
    'Accept': 'application/json, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
}

TIMEOUT = 20
_sleep = time.sleep   # tests replace this

TAMPA_LATLONG = '27.95,-82.46'

JSONLD_PAGES = [
    ('https://www.tampasdowntown.com/all-events/', 'Tampa Downtown Partnership', False),
    ('https://www.visittampabay.com/events/', 'Visit Tampa Bay', True),
    ('https://thatssotampa.com/', "That's So Tampa", True),
]
FEEDS = [
    ('https://www.tampabay.com/arc/outboundfeeds/rss/category/life-culture/?outputType=xml', 'Tampa Bay Times'),
    ('https://www.cltampa.com/feed/', 'Creative Loafing'),
    ('https://thatssotampa.com/feed/', "That's So Tampa"),
]
# A feed article whose body is kept in full because it is itself a dated events list.
WEEKLY_LIST_TITLE = re.compile(r'(top events|things to do|events happening|best live music|weekend)', re.I)
MAX_LIST_CHARS = 14000


def _get(url, headers=None, params=None, tries=2):
    """GET with one retry on a network error, 429 or 5xx. Returns the Response or None."""
    last = None
    for attempt in range(tries):
        try:
            r = requests.get(url, headers=headers or API_HEADERS, params=params, timeout=TIMEOUT)
            if r.status_code == 429 or r.status_code >= 500:
                last = f'HTTP {r.status_code}'
            else:
                return r
        except requests.RequestException as e:   # network, timeout, TLS
            last = type(e).__name__
        if attempt + 1 < tries:
            _sleep(2)
    return _Failed(last or 'failed')


class _Failed:
    """Stands in for a Response that never arrived, so callers read .ok / .status_code the same way."""
    ok = False
    status_code = 0
    text = ''
    content = b''

    def __init__(self, why):
        self.why = why

    def json(self):
        raise ValueError(self.why)


def _status(ok, count, note=''):
    return {'ok': bool(ok), 'count': int(count), 'note': note}


def _as_str(s):
    """Third-party JSON is not always a string: take the text of a {"@value": ...} object or a list, ignore the rest."""
    if isinstance(s, str):
        return s
    if isinstance(s, (int, float)) and not isinstance(s, bool):
        return str(s)
    if isinstance(s, dict):
        return _as_str(s.get('@value') or s.get('name') or '')
    if isinstance(s, list):
        return next((t for t in (_as_str(i) for i in s) if t), '')
    return ''


def _text(s, limit=None):
    out = re.sub(r'\s+', ' ', htmllib.unescape(_as_str(s))).strip()
    if BeautifulSoup is not None and '<' in out:
        out = re.sub(r'\s+', ' ', BeautifulSoup(out, 'html.parser').get_text(' ', strip=True)).strip()
    return out[:limit] if limit else out


def _fmt_time(hhmmss):
    try:
        return datetime.strptime(hhmmss, '%H:%M:%S').strftime('%I:%M %p').lstrip('0')
    except (ValueError, TypeError):
        return ''


def _price_text(lo, hi):
    """'$25', '$25 to $90', or ''. Never '$20-$20'."""
    try:
        lo = int(round(float(lo))) if lo not in (None, '') else None
        hi = int(round(float(hi))) if hi not in (None, '') else None
    except (TypeError, ValueError):
        return ''
    if lo is None and hi is None:
        return ''
    if lo is None or hi is None or lo == hi:
        return f'${lo if lo is not None else hi}'
    return f'${lo} to ${hi}'


# ── Ticketmaster ─────────────────────────────────────────────────────

_TM_SKIP_TITLE = re.compile(r'\b(parking|vip upgrade|upgrade package|meet\s*&?\s*greet package|shuttle)\b', re.I)


def parse_ticketmaster(payload, plan):
    """Ticketmaster Discovery reply -> events, shows that repeat on several dates folded into one."""
    events = dicts(as_dict(as_dict(payload).get('_embedded')).get('events'))
    folded = {}
    for ev in events:
        title = clean(ev.get('name'))
        if not title or _TM_SKIP_TITLE.search(title) or is_political(title):
            continue
        status = clean(as_dict(as_dict(ev.get('dates')).get('status')).get('code')).lower()
        if status in ('cancelled', 'canceled', 'postponed', 'rescheduled'):
            continue
        venue = first_dict(as_dict(ev.get('_embedded')).get('venues'))
        starts = as_dict(as_dict(ev.get('dates')).get('start'))
        d = clean(starts.get('localDate'))
        try:
            dd = date.fromisoformat(d)
        except ValueError:
            continue
        if not (plan['start'] <= dd <= plan['end']):
            continue
        t = _fmt_time(clean(starts.get('localTime')))
        prices = first_dict(ev.get('priceRanges'))
        classification = first_dict(ev.get('classifications'))
        addr = as_dict(venue.get('address'))
        city = clean(as_dict(venue.get('city')).get('name'))
        line1 = clean(addr.get('line1'))
        address = ', '.join(p for p in (line1, city) if p)
        key = (title.lower(), clean(venue.get('name')).lower())
        rec = folded.get(key)
        if rec is None:
            rec = {
                'source': 'Ticketmaster', 'title': title, 'venue': clean(venue.get('name')),
                'address': address, 'date': d, 'weekday': wx_weekday(dd), 'time': t,
                'price': _price_text(prices.get('min'), prices.get('max')),
                'url': clean(ev.get('url')),
                'category': clean(as_dict(classification.get('segment')).get('name')),
                'genre': clean(as_dict(classification.get('genre')).get('name')),
                'status': 'upcoming', 'time_trustworthy': bool(t),
                'other_dates': [],
            }
            folded[key] = rec
        elif d != rec['date']:
            rec['other_dates'].append(f'{wx_weekday(dd)[:3]} {d}' + (f' {t}' if t else ''))
    return sorted(folded.values(), key=lambda e: (e['date'], e['time'] or '', e['title']))


def wx_weekday(d):
    return ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][d.weekday()]


def fetch_ticketmaster(plan):
    key = os.environ.get('TICKETMASTER_API_KEY', '')
    if not key:
        return [], _status(False, 0, 'no TICKETMASTER_API_KEY')
    # The window is the issue week in Tampa time; UTC bounds one day wide on each side, then filtered by local date.
    start = (plan['start'] - timedelta(days=1)).strftime('%Y-%m-%dT00:00:00Z')
    end = (plan['end'] + timedelta(days=2)).strftime('%Y-%m-%dT00:00:00Z')
    r = _get('https://app.ticketmaster.com/discovery/v2/events.json', params={
        'apikey': key, 'latlong': TAMPA_LATLONG, 'radius': '25', 'unit': 'miles', 'size': 200,
        'sort': 'date,asc', 'startDateTime': start, 'endDateTime': end, 'locale': '*',
    })
    if not r.ok:
        return [], _status(False, 0, f'HTTP {r.status_code}' if r.status_code else getattr(r, 'why', 'failed'))
    try:
        events = parse_ticketmaster(r.json(), plan)
    except ValueError:
        return [], _status(False, 0, 'reply was not JSON')
    return events, _status(True, len(events))


# ── schema.org Event data inside ordinary web pages ──────────────────

def _walk_events(x, found):
    if isinstance(x, dict):
        t = x.get('@type')
        kinds = [k for k in (t if isinstance(t, list) else [t]) if isinstance(k, str)]
        if any(k == 'Festival' or k.endswith('Event') for k in kinds):       # Event, MusicEvent, SocialEvent, ...
            found.append(x)
        for v in x.values():
            _walk_events(v, found)
    elif isinstance(x, list):
        for v in x:
            _walk_events(v, found)


_TIME_IN_TEXT = re.compile(r'\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)\b', re.I)


def parse_jsonld_events(page_html, source, time_trustworthy, plan):
    """Events found in <script type=application/ld+json> blocks that overlap the issue week."""
    if BeautifulSoup is None or not page_html:
        return []
    soup = BeautifulSoup(page_html, 'html.parser')
    found = []
    for s in soup.find_all('script', type='application/ld+json'):
        try:
            _walk_events(json.loads(s.string or s.get_text() or ''), found)
        except (ValueError, TypeError, RecursionError):
            continue
    out, seen = [], set()
    for e in found:
        try:
            rec = _one_jsonld_event(e, source, time_trustworthy, plan, seen)
        except Exception:                      # one odd record never costs the others
            continue
        if rec:
            out.append(rec)
    return sorted(out, key=lambda e: (e['status'] != 'upcoming', e['date'], e['title']))


def _one_jsonld_event(e, source, time_trustworthy, plan, seen):
    """One schema.org Event -> our record, or None when it is outside the week, political or a duplicate."""
    title = _text(e.get('name'))
    desc = _text(e.get('description'))
    if not title or is_political(title) or is_political(desc[:300]):
        return None
    start_raw, end_raw = clean(_as_str(e.get('startDate'))), clean(_as_str(e.get('endDate')))
    try:
        sd = date.fromisoformat(start_raw[:10])
        ed = date.fromisoformat((end_raw or start_raw)[:10])
    except ValueError:
        return None
    if ed < plan['start'] or sd > plan['end']:
        return None
    loc = e.get('location') or {}
    loc = loc[0] if isinstance(loc, list) and loc else loc
    loc = loc if isinstance(loc, dict) else {}
    addr = loc.get('address')
    if isinstance(addr, list) and addr:
        addr = addr[0]
    if isinstance(addr, dict):
        addr = ', '.join(clean(_as_str(addr.get(k))) for k in ('streetAddress', 'addressLocality') if addr.get(k))
    offers = e.get('offers')
    offers = offers[0] if isinstance(offers, list) and offers else offers
    price = offers.get('price') if isinstance(offers, dict) else None
    price = '' if price in (None, '', 0, '0', '0.00', 0.0) else clean(_as_str(price))   # 0 is a site default, not "free"
    key = (title.lower(), sd.isoformat())
    if key in seen:
        return None
    seen.add(key)
    url = e.get('url') if isinstance(e.get('url'), str) else ''
    return {
        'source': source, 'title': title, 'venue': _text(loc.get('name')),
        'address': _text(addr) if addr else '',
        'date': sd.isoformat(), 'end_date': ed.isoformat(),
        'weekday': wx_weekday(sd),
        'status': 'ongoing' if sd < plan['start'] else 'upcoming',
        # Tampa Downtown's own clock times are 5 to 6 hours early; only times written in the text are trusted.
        'time': '' if not time_trustworthy else (start_raw[11:16] if 'T' in start_raw and start_raw[11:16] not in ('', '00:00') else ''),
        'times_in_description': _TIME_IN_TEXT.findall(desc)[:4],
        'price': price, 'url': clean(url), 'description': desc[:300],
        'time_trustworthy': bool(time_trustworthy),
    }


def fetch_jsonld_events(plan):
    events, status = [], {}
    for url, source, trusted in JSONLD_PAGES:
        r = _get(url, headers=BROWSER_HEADERS)
        if not r.ok:
            status[source + ' events page'] = _status(False, 0, f'HTTP {r.status_code}' if r.status_code else getattr(r, 'why', 'failed'))
            continue
        got = parse_jsonld_events(r.text, source, trusted, plan)
        events += got
        status[source + ' events page'] = _status(bool(got), len(got), '' if got else 'page loaded but no events in the issue week')
    return events, status


# ── RSS feeds (leads, with links) ────────────────────────────────────

def _localname(tag):
    return tag.rsplit('}', 1)[-1] if isinstance(tag, str) else ''


def parse_feed(xml_bytes, source, limit=40):
    """RSS 2.0 or Atom -> items with title, link, published, categories, summary and body text."""
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return []
    items = []
    for node in root.iter():
        name = _localname(node.tag)
        if name not in ('item', 'entry'):
            continue
        rec = {'categories': []}
        body = ''
        for ch in node:
            n = _localname(ch.tag)
            val = (ch.text or '').strip()
            if n == 'title':
                rec['title'] = _text(val)
            elif n == 'link':
                rec['link'] = clean(ch.get('href') or val)
            elif n in ('pubDate', 'published', 'updated'):
                rec.setdefault('published', val)
            elif n == 'category':
                rec['categories'].append(clean(ch.get('term') or val))
            elif n in ('description', 'summary'):
                rec['summary'] = _text(val, 400)
            elif n in ('encoded', 'content') and val:
                # <media:content> (a picture) shares the local name "content" and has no text: skip empties
                if n == 'encoded' or not body:
                    body = val
        if not rec.get('title'):
            continue
        rec['source'] = source
        rec['_body'] = _text(body)
        items.append(rec)
        if len(items) >= limit:
            break
    return items


def fetch_feeds():
    leads, weekly_lists, status = [], [], {}
    for url, source in FEEDS:
        r = _get(url)
        if not r.ok:
            status[source + ' feed'] = _status(False, 0, f'HTTP {r.status_code}' if r.status_code else getattr(r, 'why', 'failed'))
            continue
        items = parse_feed(r.content, source)
        kept = 0
        for it in items:
            if is_excluded(it['title']):
                continue
            body = it.pop('_body', '')
            lead = {k: it.get(k, '') for k in ('source', 'title', 'link', 'published', 'summary')}
            lead['categories'] = it.get('categories', [])[:4]
            if WEEKLY_LIST_TITLE.search(it['title']) and body:
                weekly_lists.append({**lead, 'text': body[:MAX_LIST_CHARS]})
            else:
                leads.append(lead)
            kept += 1
        status[source + ' feed'] = _status(kept > 0, kept, '' if items else 'no items parsed')
    return leads, weekly_lists, status


# ── Lightning home games (NHL public schedule) ───────────────────────

def parse_lightning(payload, plan):
    out = []
    for g in dicts(as_dict(payload).get('games')):
        if as_dict(g.get('homeTeam')).get('abbrev') != 'TBL':
            continue
        try:
            utc = datetime.fromisoformat(clean(g.get('startTimeUTC')).replace('Z', '+00:00'))
            off = clean(g.get('venueUTCOffset')) or '-05:00'
            sign = -1 if off.startswith('-') else 1
            local = utc + sign * timedelta(hours=int(off[1:3]), minutes=int(off[4:6]))
        except (ValueError, TypeError):
            continue
        d = local.date()
        if not (plan['start'] <= d <= plan['end']):
            continue
        away = as_dict(g.get('awayTeam'))
        out.append({
            'source': 'NHL', 'title': 'Tampa Bay Lightning vs ' + clean(
                (as_dict(away.get('placeName')).get('default') or '') + ' ' + (as_dict(away.get('commonName')).get('default') or '')),
            'venue': clean(as_dict(g.get('venue')).get('default')), 'date': d.isoformat(), 'weekday': wx_weekday(d),
            'time': local.strftime('%I:%M %p').lstrip('0'), 'status': 'upcoming', 'time_trustworthy': True,
            'tv': [clean(b.get('network')) for b in dicts(g.get('tvBroadcasts')) if b.get('network')][:4],
            'url': 'https://www.nhl.com/lightning/schedule',
        })
    return out


def fetch_lightning(plan):
    r = _get('https://api-web.nhle.com/v1/club-schedule-season/TBL/now')
    if not r.ok:
        return [], _status(False, 0, f'HTTP {r.status_code}' if r.status_code else getattr(r, 'why', 'failed'))
    try:
        games = parse_lightning(r.json(), plan)
    except ValueError:
        return [], _status(False, 0, 'reply was not JSON')
    return games, _status(True, len(games), '' if games else 'no home games in the issue week')


# ── Tampa Theatre (what is playing) ──────────────────────────────────

def parse_theatre(page_html):
    if BeautifulSoup is None or not page_html:
        return []
    soup = BeautifulSoup(page_html, 'html.parser')
    cp = soup.find(id='currently_playing')
    out = []
    for block in (cp.select('.current-featured') if cp else []):
        ps = [clean(p.get_text(' ', strip=True)) for p in block.select('.current-featured-content p')]
        a = block.find('a', href=True)
        cat = block.select_one('.category-label')
        if ps and ps[0]:
            out.append({'title': ps[0], 'dates': ps[1] if len(ps) > 1 else '', 'url': a['href'] if a else '',
                        'category': clean(cat.get_text(' ', strip=True)) if cat else ''})
    return out[:40]


def fetch_theatre():
    r = _get('https://tampatheatre.org/')       # the site resets a connection that sends a browser User-Agent
    if not r.ok:
        return [], _status(False, 0, f'HTTP {r.status_code}' if r.status_code else getattr(r, 'why', 'failed'))
    listings = parse_theatre(r.text)
    return listings, _status(bool(listings), len(listings))


# ── Weather, water, sky ──────────────────────────────────────────────

def is_real_day(row):
    """A forecast day we can print: both numbers are real. A day with only a high or only a low is not."""
    return isinstance(row.get('high'), int) and isinstance(row.get('low'), int) and not wx.is_forecast_unavailable(row)


def fetch_weather_block(plan):
    """Real forecast for the issue week, water data, sun and moon. Numbers are never invented."""
    rows = wx.fetch_tampa_weather(7, start=plan['start'], use_open_meteo=False)
    real = [r for r in rows if is_real_day(r)]
    water = {}
    try:
        water = wx.fetch_on_the_water(start=plan['start'], days=7) or {}
    except Exception as e:          # the water block is optional; never let it stop the issue
        water = {'error': type(e).__name__}
    sky = []
    for d in plan['days']:
        dd = date.fromisoformat(d['date'])
        try:
            sky.append({'date': d['date'], 'day': d['short'], **wx.sun_times(dd), **wx.moon_phase(dd)})
        except Exception:
            continue
    status = _status(len(real) >= 5, len(real), '' if len(real) >= 5 else f'only {len(real)} of 7 days have a real forecast')
    return rows, water, sky, status


# ── Everything together ──────────────────────────────────────────────

def _guard(label, fn, *args, empty=()):
    """Run one source. Whatever goes wrong inside it (a surprise in a page, a library error) is recorded, not raised."""
    try:
        return fn(*args)
    except Exception as e:
        return list(empty), _status(False, 0, f'error: {type(e).__name__}')


def gather(plan):
    """Run every source. Returns (bundle, status). Each source is independent; none can stop the others."""
    status = {}
    bundle = {'issue': {k: v for k, v in plan.items() if k not in ('start', 'end')}}

    try:
        rows, water, sky, status['National Weather Service forecast'] = fetch_weather_block(plan)
    except Exception as e:
        rows, water, sky = [], {}, []
        status['National Weather Service forecast'] = _status(False, 0, f'error: {type(e).__name__}')
    bundle['weather'] = rows
    bundle['on_the_water'] = water
    bundle['sky'] = sky

    tm, status['Ticketmaster'] = _guard('Ticketmaster', fetch_ticketmaster, plan)
    try:
        ld, ld_status = fetch_jsonld_events(plan)
    except Exception as e:
        ld, ld_status = [], {'Event pages': _status(False, 0, f'error: {type(e).__name__}')}
    status.update(ld_status)
    nhl, status['NHL schedule'] = _guard('NHL schedule', fetch_lightning, plan)
    try:
        leads, weekly_lists, feed_status = fetch_feeds()
    except Exception as e:
        leads, weekly_lists, feed_status = [], [], {'Feeds': _status(False, 0, f'error: {type(e).__name__}')}
    status.update(feed_status)
    theatre, status['Tampa Theatre'] = _guard('Tampa Theatre', fetch_theatre)

    bundle['events'] = tm + nhl + ld
    bundle['weekly_event_lists'] = weekly_lists
    bundle['news_leads'] = leads
    bundle['tampa_theatre_now_playing'] = theatre
    bundle['source_status'] = status
    return bundle, status


def bundle_size(bundle):
    return len(json.dumps(bundle, ensure_ascii=False))


def _when(published):
    """A feed date (RSS or Atom) as a sortable datetime; unknown dates sort as the oldest."""
    from email.utils import parsedate_to_datetime
    s = (published or '').strip()
    for parse in (parsedate_to_datetime, lambda x: datetime.fromisoformat(x.replace('Z', '+00:00'))):
        try:
            d = parse(s)
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            continue
    return datetime.min.replace(tzinfo=timezone.utc)


def newest_lists(lists, limit):
    """The most recent weekly events lists, at least one per source before a source gets a second."""
    ranked = sorted(lists, key=lambda l: _when(l.get('published')), reverse=True)
    picked, seen_sources = [], set()
    for l in ranked:
        if l['source'] not in seen_sources:
            picked.append(l)
            seen_sources.add(l['source'])
    for l in ranked:
        if l not in picked:
            picked.append(l)
    return sorted(picked[:limit], key=lambda l: _when(l.get('published')), reverse=True)


def compact(bundle, max_lists=3, list_chars=9000, max_leads=30):
    """The smaller copy the research step reads. The full bundle is still used to check the finished issue."""
    events = []
    for e in bundle.get('events', []):
        r = {k: e[k] for k in ('title', 'venue', 'address', 'date', 'end_date', 'weekday', 'time', 'price', 'url',
                               'status', 'times_in_description', 'category', 'genre', 'tv', 'other_dates', 'source') if e.get(k)}
        if e.get('description'):
            r['description'] = e['description'][:200]
        events.append(r)
    lists = newest_lists(bundle.get('weekly_event_lists', []), max_lists)
    lists = [{**{k: l[k] for k in ('source', 'title', 'link', 'published')}, 'text': l['text'][:list_chars]} for l in lists]
    leads = [{'source': l['source'], 'title': l['title'], 'link': l['link'], 'published': (l.get('published') or '')[:16],
              'summary': (l.get('summary') or '')[:160]} for l in bundle.get('news_leads', [])[:max_leads]]
    out = {k: bundle[k] for k in ('issue', 'weather', 'sky', 'on_the_water', 'source_status') if k in bundle}
    out.update({'events': events, 'weekly_event_lists': lists, 'news_leads': leads,
                'tampa_theatre_now_playing': [{'title': t['title'], 'dates': t['dates']} for t in bundle.get('tampa_theatre_now_playing', [])[:15]]})
    return out
