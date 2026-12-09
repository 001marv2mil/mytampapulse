"""
Real Tampa weather for the weekly newsletter writer. No API key, no account.

    fetch_tampa_weather(days=7)

returns EXACTLY the structure generate_newsletter.fetch_weather() returns: a list of
dicts with the keys  day, emoji, high, low, desc

    {'day': 'Thu', 'emoji': '🌧️', 'high': 74, 'low': 55, 'desc': 'Rain showers likely, 65% rain'}

(day = 3-letter weekday, high/low = whole degrees Fahrenheit, desc = one clean line with no
pipe or line break, so it can sit in the markdown weather table).

Where the numbers come from, in order:
  1. National Weather Service  api.weather.gov  (US government, public domain, no key)
       - grid forecast TBW/71,98 (Tampa, 27.95,-82.46)  -> highs, lows, conditions, rain chance
       - the same grid's raw data, only to fill a low the 7-day text forecast leaves out
         (on a Wednesday-night run the 7th day only has a daytime period)
  2. Open-Meteo  api.open-meteo.com  -> only for days NWS could not supply, or if NWS is down.
       NOTE: Open-Meteo's free tier is for non-commercial use. Set use_open_meteo=False if the
       newsletter counts as commercial; the table then shows "Forecast unavailable" instead.
  3. Nothing. A day with no real data is shown as
       {'day': 'Thu', 'emoji': '❓', 'high': '--', 'low': '--', 'desc': 'Forecast unavailable'}
     Numbers are NEVER invented. Check with is_forecast_unavailable(row) / all_unavailable(rows).

The days start TOMORROW (Tampa time) unless start=<date> is given, so a Wednesday-night run
gives Thursday through next Wednesday.

Also in this file (optional, for an "On the Water" / "Sky" section; each returns None or []
when its source is down, never made-up values):
    fetch_marine_forecast()   NWS marine forecast, Tampa Bay + Gulf coastal waters (text)
    fetch_tides()             NOAA high/low tide predictions for a Tampa Bay station
    fetch_water_temp()        NOAA latest water temperature
    fetch_on_the_water()      all three together
    sun_times(date)           sunrise/sunset computed locally (no network), +/- 1 minute
    moon_phase(date)          moon phase computed locally (no network), +/- 1 day at the edges
"""

import math
import os
import re
import time
from datetime import date, datetime, timedelta, timezone

import requests

# ── Settings ─────────────────────────────────────────────────────────

LAT, LON = 27.95, -82.46            # Tampa
NWS_GRID = 'TBW/71,98'              # NWS Tampa Bay office grid cell that contains the point above
NWS_BASE = 'https://api.weather.gov'
OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast'
NOAA_URL = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter'

# NWS asks every client to identify itself. Override with TAMPA_PULSE_USER_AGENT if you want
# to add a contact address. Nothing private goes in here.
USER_AGENT = os.environ.get('TAMPA_PULSE_USER_AGENT') or 'TampaPulseNewsletter/1.0 (+https://www.mytampapulse.com)'

UNAVAILABLE = 'Forecast unavailable'
UNAVAILABLE_EMOJI = '❓'            # must not be empty: the website table parser drops empty cells
NO_NUMBER = '--'

TIMEOUT = 10
TRIES = 2                           # one retry on a network error / 5xx / 429
_sleep = time.sleep                 # tests replace this

# NOAA CO-OPS tide stations (all verified live 2026-12-07)
TIDE_STATIONS = {
    '8726520': 'St. Petersburg (Tampa Bay)',
    '8726667': 'McKay Bay Entrance (Tampa)',
    '8726724': 'Clearwater Beach (Gulf)',
}
# NWS marine forecast zones, both issued by the Tampa Bay office (verified live 2026-12-07)
MARINE_ZONES = {
    'GMZ830': 'Tampa Bay',
    'GMZ853': 'Gulf coastal waters, Englewood to Tarpon Springs, out 20 NM',
}

_WEATHER_ROW_KEYS = ('day', 'emoji', 'high', 'low', 'desc')

# ── Small helpers ────────────────────────────────────────────────────


def _clean(text):
    """One line of plain text that is safe inside a markdown table cell."""
    if not isinstance(text, str):
        return ''
    return re.sub(r'\s+', ' ', text.replace('|', '/')).strip()


def _get_json(url, params=None, accept='application/json'):
    """GET -> parsed JSON, or None. Retries once on network error, 5xx and 429."""
    for attempt in range(TRIES):
        try:
            r = requests.get(url, params=params, timeout=TIMEOUT,
                             headers={'User-Agent': USER_AGENT, 'Accept': accept})
        except Exception as e:                       # noqa: BLE001 - any network failure
            print(f'  [Weather] {url.split("?")[0]} -> {type(e).__name__}')
        else:
            status = getattr(r, 'status_code', 0)
            if status == 200:
                try:
                    return r.json()
                except Exception:                    # noqa: BLE001 - not JSON
                    print(f'  [Weather] {url.split("?")[0]} -> reply was not JSON')
                    return None
            print(f'  [Weather] {url.split("?")[0]} -> HTTP {status}')
            if status not in (429, 500, 502, 503, 504):
                return None
        if attempt + 1 < TRIES:
            _sleep(1.5)
    return None


def _nth_sunday(year, month, n):
    d = date(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)       # first Sunday
    return d + timedelta(weeks=n - 1)


def tampa_offset_hours(utc_dt):
    """-4 during US daylight time, else -5. DST: 2nd Sunday of March 2:00 to 1st Sunday of Nov 2:00."""
    y = utc_dt.year
    start = datetime.combine(_nth_sunday(y, 3, 2), datetime.min.time()) + timedelta(hours=7)   # 2:00 EST = 07:00 UTC
    end = datetime.combine(_nth_sunday(y, 11, 1), datetime.min.time()) + timedelta(hours=6)    # 2:00 EDT = 06:00 UTC
    naive = utc_dt.replace(tzinfo=None)
    return -4 if start <= naive < end else -5


def tampa_today(now_utc=None):
    """Today's date in Tampa, whatever time zone the computer runs in."""
    now_utc = now_utc or datetime.now(timezone.utc)
    return (now_utc + timedelta(hours=tampa_offset_hours(now_utc))).date()


def _day_label(d):
    return d.strftime('%a')


def _to_int_f(value):
    """A temperature as whole degrees F, or None if it is missing or absurd."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or not -20 <= value <= 125:    # NaN or not a Tampa temperature
        return None
    return int(round(value))


def _sentence(text):
    text = _clean(text)
    return text[:1].upper() + text[1:].lower() if text else ''


def _pick_emoji(text, pop=None):
    """Emoji for a conditions line. Same set the old writer and past issues used."""
    t = (text or '').lower()
    if 'thunder' in t or 'storm' in t:
        return '⛈️'
    if any(w in t for w in ('rain', 'shower', 'drizzle')):
        soft = 'chance' in t or 'slight' in t or 'isolated' in t or (pop is not None and pop < 50)
        return '🌦️' if soft else '🌧️'
    if any(w in t for w in ('snow', 'sleet', 'freezing')) or re.search(r'\bice\b', t):
        return '❄️'
    if 'mostly cloudy' in t or 'overcast' in t or t.strip() in ('cloudy', 'cloudy.'):
        return '☁️'
    if 'partly' in t:
        return '⛅'
    if 'mostly sunny' in t or 'mostly clear' in t or 'few clouds' in t:
        return '🌤️'
    if 'sunny' in t or 'clear' in t:
        return '☀️'
    if any(w in t for w in ('fog', 'mist', 'haze', 'smoke')):
        return '🌫️'
    return '⛅'


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _compose_desc(conditions, pop, night_pop=None):
    """'Rain showers likely, 65% rain'. The daytime chance is added at 20% or more; a dry day with a
    wet night (30% or more) says '..., 40% rain at night' so Wednesday afternoon is not called rainy."""
    text = _sentence(conditions)
    if not text:
        return ''
    if _is_num(pop) and pop >= 20:
        text += f', {int(round(pop))}% rain'
    elif _is_num(night_pop) and night_pop >= 30:
        text += f', {int(round(night_pop))}% rain at night'
    return text


def unavailable_row(d):
    return {'day': _day_label(d), 'emoji': UNAVAILABLE_EMOJI, 'high': NO_NUMBER, 'low': NO_NUMBER, 'desc': UNAVAILABLE}


def is_forecast_unavailable(row):
    """True for a row that carries no real forecast."""
    return (row or {}).get('desc') == UNAVAILABLE


def all_unavailable(rows):
    return not rows or all(is_forecast_unavailable(r) for r in rows)


# ── Source 1: National Weather Service ───────────────────────────────


def _nws_url(path):
    return f'{NWS_BASE}/gridpoints/{NWS_GRID}{path}'


def _fetch_nws_periods():
    """List of NWS forecast periods, or []. Tries the fixed grid first, then asks NWS for the grid."""
    data = _get_json(_nws_url('/forecast'), accept='application/geo+json')
    if not isinstance(data, dict):
        points = _get_json(f'{NWS_BASE}/points/{LAT},{LON}', accept='application/geo+json')
        url = ((points or {}).get('properties') or {}).get('forecast') if isinstance(points, dict) else None
        if isinstance(url, str) and url.startswith(NWS_BASE + '/'):   # never follow a link to another host
            data = _get_json(url, accept='application/geo+json')
    props = data.get('properties') if isinstance(data, dict) else None
    periods = props.get('periods') if isinstance(props, dict) else None
    return [p for p in periods if isinstance(p, dict)] if isinstance(periods, list) else []


def _period_temp_f(p):
    t = p.get('temperature')
    if isinstance(t, (int, float)) and not isinstance(t, bool) and str(p.get('temperatureUnit', 'F')).upper() == 'C':
        t = t * 9 / 5 + 32
    return _to_int_f(t)


def _period_pop(p):
    v = p.get('probabilityOfPrecipitation')
    v = v.get('value') if isinstance(v, dict) else None
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _nws_by_date(periods):
    """{date: {'high','low','conditions','pop'}} from NWS day/night periods (local dates)."""
    out = {}
    for p in periods:
        start = p.get('startTime')
        if not isinstance(start, str) or len(start) < 10:
            continue
        try:
            d = date.fromisoformat(start[:10])           # NWS startTime is already Tampa local time
        except ValueError:
            continue
        rec = out.setdefault(d, {'high': None, 'low': None, 'conditions': '', 'pop': None, 'night_pop': None})
        temp = _period_temp_f(p)
        pop = _period_pop(p)
        if p.get('isDaytime') is True:
            rec['high'] = temp
            rec['conditions'] = _clean(p.get('shortForecast'))
            rec['pop'] = pop                                  # chance of rain in the daytime
        elif p.get('isDaytime') is False:
            rec['low'] = temp
            if not rec['conditions']:
                rec['conditions'] = _clean(p.get('shortForecast'))
            rec['night_pop'] = pop                            # chance of rain that evening/night
    return out


def _nws_grid_lows(offset_hours):
    """{local date: low F} from the NWS raw grid (minTemperature, each value = one night)."""
    data = _get_json(_nws_url(''), accept='application/geo+json')
    props = data.get('properties') if isinstance(data, dict) else None
    block = props.get('minTemperature') if isinstance(props, dict) else None
    values = block.get('values') if isinstance(block, dict) else None
    lows = {}
    for item in values if isinstance(values, list) else []:
        try:
            start_utc = datetime.fromisoformat(str(item['validTime']).split('/')[0])
            celsius = item['value']
        except Exception:                                    # noqa: BLE001
            continue
        f = _to_int_f(celsius * 9 / 5 + 32) if isinstance(celsius, (int, float)) and not isinstance(celsius, bool) else None
        if f is None:
            continue
        # a night block starts at about 7-8 PM local: its local date is the date of the evening
        lows[(start_utc + timedelta(hours=offset_hours)).date()] = f
    return lows


# ── Source 2: Open-Meteo ─────────────────────────────────────────────

_WMO = {
    0: 'Sunny', 1: 'Mostly sunny', 2: 'Partly cloudy', 3: 'Cloudy',
    45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
    66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow',
    80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers',
    95: 'Thunderstorms', 96: 'Thunderstorms', 99: 'Thunderstorms',
}


def _fetch_open_meteo(start, end):
    """{date: {'high','low','conditions','pop'}} for start..end, or {}."""
    data = _get_json(OPEN_METEO_URL, params={
        'latitude': LAT, 'longitude': LON, 'timezone': 'America/New_York',
        'daily': 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        'temperature_unit': 'fahrenheit', 'start_date': start.isoformat(), 'end_date': end.isoformat(),
    })
    daily = data.get('daily') if isinstance(data, dict) else None
    if not isinstance(daily, dict) or not isinstance(daily.get('time'), list):
        return {}
    out = {}
    for i, ds in enumerate(daily['time']):
        def at(key):
            arr = daily.get(key)
            return arr[i] if isinstance(arr, list) and i < len(arr) else None
        try:
            d = date.fromisoformat(str(ds))
        except ValueError:
            continue
        code = at('weather_code')
        pop = at('precipitation_probability_max')
        out[d] = {'high': _to_int_f(at('temperature_2m_max')), 'low': _to_int_f(at('temperature_2m_min')),
                  'conditions': _WMO.get(code, '') if isinstance(code, int) else '',
                  'pop': pop if isinstance(pop, (int, float)) and not isinstance(pop, bool) else None}
    return out


# ── The function the writer calls ────────────────────────────────────


def _row(d, rec):
    """A finished row from a record, or None if there is nothing real to show."""
    if not rec or (rec.get('high') is None and rec.get('low') is None) or not rec.get('conditions'):
        return None
    return {
        'day': _day_label(d),
        'emoji': _pick_emoji(rec['conditions'], rec.get('pop')),
        'high': rec['high'] if rec['high'] is not None else NO_NUMBER,
        'low': rec['low'] if rec['low'] is not None else NO_NUMBER,
        'desc': _compose_desc(rec['conditions'], rec.get('pop'), rec.get('night_pop')),
    }


def fetch_tampa_weather(days=7, start=None, use_open_meteo=True):
    """The weather table rows for the newsletter. See the module doc for the exact shape."""
    days = max(1, min(int(days), 14))
    start = start or (tampa_today() + timedelta(days=1))
    wanted = [start + timedelta(days=i) for i in range(days)]

    # 1. NWS
    nws = _nws_by_date(_fetch_nws_periods())
    recs = {d: dict(nws[d]) for d in wanted if d in nws}
    if recs:
        # a low the text forecast leaves out comes from the same office's raw grid
        if any(r['low'] is None for r in recs.values()):
            offset = tampa_offset_hours(datetime.combine(start, datetime.min.time()) + timedelta(hours=12))
            grid_lows = _nws_grid_lows(offset)
            for d, r in recs.items():
                if r['low'] is None and d in grid_lows:
                    r['low'] = grid_lows[d]
        print(f'  [Weather] NWS gave {len(recs)} of {days} days')

    # 2. Open-Meteo, only for what is still missing
    def incomplete(d):
        r = recs.get(d)
        return not r or r['high'] is None or r['low'] is None or not r['conditions']

    if use_open_meteo and any(incomplete(d) for d in wanted):
        om = _fetch_open_meteo(wanted[0], wanted[-1])
        used = 0
        for d in wanted:
            if incomplete(d) and d in om:
                base = recs.setdefault(d, {'high': None, 'low': None, 'conditions': '', 'pop': None, 'night_pop': None})
                for k in ('high', 'low', 'conditions', 'pop'):
                    if base.get(k) in (None, '') and om[d].get(k) not in (None, ''):
                        base[k] = om[d][k]
                used += 1
        if used:
            print(f'  [Weather] Open-Meteo filled {used} day(s)')

    # 3. build the rows; a day with nothing real says so
    rows = []
    for d in wanted:
        rows.append(_row(d, recs.get(d)) or unavailable_row(d))
    if all_unavailable(rows):
        print('  [Weather] No live forecast available - table will say so')
    else:
        print(f'  [Weather] Got {sum(not is_forecast_unavailable(r) for r in rows)} real day(s) of {days}')
    return rows


# ── Optional extras: water, tides, sun, moon ─────────────────────────


def fetch_marine_forecast(zones=None, max_periods=4):
    """NWS marine forecast text. -> {'updated': str, 'zones': [{'zone','name','periods':[{'name','text'}]}]} or None.
    (Each zone reply is 0.4-0.8 MB because NWS includes the zone outline; fetch only what you print.)"""
    out, updated = [], ''
    for zone, name in (zones or MARINE_ZONES).items():
        data = _get_json(f'{NWS_BASE}/zones/forecast/{zone}/forecast', accept='application/geo+json')
        props = data.get('properties') if isinstance(data, dict) else None
        periods = props.get('periods') if isinstance(props, dict) else None
        if not isinstance(periods, list):
            continue
        keep = [{'name': _clean(p.get('name')), 'text': _clean(p.get('detailedForecast'))}
                for p in periods[:max_periods] if isinstance(p, dict) and _clean(p.get('detailedForecast'))]
        if keep:
            out.append({'zone': zone, 'name': name, 'periods': keep})
            updated = updated or _clean(props.get('updated'))
    return {'updated': updated, 'zones': out} if out else None


def fetch_tides(station='8726520', start=None, days=7):
    """High/low tide predictions -> [{'time': '2026-12-07 23:44', 'date': '2026-12-07', 'type': 'high'|'low', 'feet': 2.42}]."""
    start = start or tampa_today()
    data = _get_json(NOAA_URL, params={
        'product': 'predictions', 'datum': 'MLLW', 'interval': 'hilo', 'station': station,
        'begin_date': start.strftime('%Y%m%d'), 'end_date': (start + timedelta(days=max(1, days) - 1)).strftime('%Y%m%d'),
        'units': 'english', 'time_zone': 'lst_ldt', 'format': 'json', 'application': 'TampaPulseNewsletter'})
    preds = data.get('predictions') if isinstance(data, dict) else None
    out = []
    for p in preds if isinstance(preds, list) else []:
        try:
            t = str(p['t'])
            kind = {'H': 'high', 'L': 'low'}[p['type']]
            out.append({'time': t, 'date': t[:10], 'type': kind, 'feet': round(float(p['v']), 2)})
        except Exception:                                    # noqa: BLE001
            continue
    return out


def fetch_water_temp(station='8726520'):
    """Latest water temperature -> {'station','name','f','time'} or None."""
    data = _get_json(NOAA_URL, params={
        'product': 'water_temperature', 'station': station, 'date': 'latest',
        'units': 'english', 'time_zone': 'lst_ldt', 'format': 'json', 'application': 'TampaPulseNewsletter'})
    try:
        row = data['data'][0]
        return {'station': station, 'name': TIDE_STATIONS.get(station, station), 'f': round(float(row['v']), 1), 'time': str(row['t'])}
    except Exception:                                        # noqa: BLE001
        return None


def fetch_on_the_water(start=None, days=7):
    """Everything for an 'On the Water' box in one dict. A missing piece is None / []."""
    return {
        'marine': fetch_marine_forecast(),
        'tides': {name: fetch_tides(sid, start, days) for sid, name in TIDE_STATIONS.items() if sid != '8726724'},
        'water_temp': fetch_water_temp('8726520'),
    }


def sun_times(d, lat=LAT, lon=LON):
    """Sunrise and sunset for date d in Tampa local time, e.g. {'sunrise': '7:08 AM', 'sunset': '5:34 PM'}.
    NOAA solar-position formulas; no network. Within a minute or two of the Naval Observatory."""
    g = 2 * math.pi / 365 * (d.timetuple().tm_yday - 1 + 0.0)
    eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                       - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
            + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    la = math.radians(lat)
    cos_ha = math.cos(math.radians(90.833)) / (math.cos(la) * math.cos(decl)) - math.tan(la) * math.tan(decl)
    ha = math.degrees(math.acos(max(-1.0, min(1.0, cos_ha))))
    noon_utc = datetime(d.year, d.month, d.day, 12, tzinfo=timezone.utc)
    off = tampa_offset_hours(noon_utc)
    def fmt(minutes_utc):
        local = (minutes_utc + off * 60) % 1440
        h, m = divmod(int(round(local)), 60)
        if h == 24:
            h = 0
        return f'{(h % 12) or 12}:{m:02d} {"AM" if h < 12 else "PM"}'
    return {'sunrise': fmt(720 - 4 * (lon + ha) - eqtime), 'sunset': fmt(720 - 4 * (lon - ha) - eqtime)}


_SYNODIC = 29.530588853
_NEW_MOON_EPOCH = datetime(2000, 1, 6, 18, 14, tzinfo=timezone.utc)


def moon_phase(d):
    """Moon at Tampa-local noon on date d -> {'phase': 'Waning Crescent', 'illumination': 2}.
    Mean-orbit formula, no network: a named phase can be off by a day right at the edges."""
    noon = datetime(d.year, d.month, d.day, 12, tzinfo=timezone.utc) - timedelta(hours=tampa_offset_hours(datetime(d.year, d.month, d.day, 17)))
    age = ((noon - _NEW_MOON_EPOCH).total_seconds() / 86400) % _SYNODIC
    illum = (1 - math.cos(2 * math.pi * age / _SYNODIC)) / 2
    q = _SYNODIC / 4
    for i, name in enumerate(('New Moon', 'First Quarter', 'Full Moon', 'Last Quarter', 'New Moon')):
        if abs(age - i * q) <= 0.75:
            return {'phase': name, 'illumination': int(round(illum * 100))}
    names = ('Waxing Crescent', 'Waxing Gibbous', 'Waning Gibbous', 'Waning Crescent')
    return {'phase': names[min(3, int(age // q))], 'illumination': int(round(illum * 100))}


if __name__ == '__main__':
    import json
    print(json.dumps(fetch_tampa_weather(), indent=2, ensure_ascii=False))
