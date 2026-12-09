"""Tests for weather.py. Run from the automation folder:  python -I -B -m unittest discover -s tests
All offline, using real replies saved on 2026-12-07 (weather_fixtures/), except test_live,
which only runs when WEATHER_LIVE=1 (it makes the real requests, once each)."""
import copy
import json
import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
AUTOMATION = HERE.parent
sys.path.insert(0, str(AUTOMATION))
FIX = HERE / 'weather_fixtures'

import weather  # noqa: E402

weather._sleep = lambda s: None          # never really wait in tests


def fx(name):
    return json.loads((FIX / name).read_text(encoding='utf-8'))


class Resp:
    def __init__(self, status=200, payload=None):
        self.status_code, self._payload = status, payload

    def json(self):
        if self._payload is None:
            raise ValueError('no json')
        return self._payload


class FakeNet:
    """requests.get stand-in. routes: list of (url substring, status, payload). First match wins."""
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def __call__(self, url, params=None, **kw):
        full = url + ('?' + '&'.join(f'{k}={v}' for k, v in params.items()) if params else '')
        self.calls.append(full)
        for part, status, payload in self.routes:
            if part in full:
                return Resp(status, copy.deepcopy(payload))
        raise AssertionError(f'unexpected request: {url}')

    def count(self, part):
        return sum(1 for c in self.calls if part in c)


def good_routes(forecast=None):
    return [
        ('/gridpoints/TBW/71,98/forecast', 200, forecast or fx('nws_forecast.json')),
        ('/gridpoints/TBW/71,98', 200, fx('nws_gridpoints.json')),
        ('open-meteo.com', 200, fx('openmeteo.json')),
    ]


DOWN = [('api.weather.gov', 503, None), ('open-meteo.com', 503, None)]


def with_net(test, routes):
    net = FakeNet(routes)
    original = weather.requests.get
    weather.requests.get = net
    test.addCleanup(setattr, weather.requests, 'get', original)
    return net


class Quiet(unittest.TestCase):
    def setUp(self):
        import contextlib, io
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)


class NwsPath(Quiet):
    def test_real_week_from_nws(self):
        net = with_net(self, good_routes())
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertEqual([r['day'] for r in rows], ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'])
        self.assertEqual([(r['high'], r['low']) for r in rows],
                         [(82, 67), (80, 67), (74, 55), (64, 47), (70, 60), (76, 67), (77, 66)])
        thu = rows[2]
        self.assertEqual(thu['desc'], 'Rain showers likely, 65% rain')
        self.assertEqual(thu['emoji'], '🌧️')
        self.assertEqual([r['desc'] for r in rows], [
            'Patchy fog then mostly sunny', 'Partly sunny, 40% rain at night', 'Rain showers likely, 65% rain',
            'Mostly sunny', 'Sunny', 'Scattered rain showers, 52% rain', 'Chance rain showers, 58% rain'])
        self.assertEqual([r['emoji'] for r in rows], ['🌤️', '⛅', '🌧️', '🌤️', '☀️', '🌧️', '🌦️'])
        # Monday had no night period: the low came from the NWS grid, Open-Meteo was not needed
        self.assertEqual(net.count('open-meteo'), 0)
        self.assertEqual(net.count('/gridpoints/TBW/71,98/forecast'), 1)

    def test_no_pipes_or_line_breaks_get_into_the_table(self):
        forecast = fx('nws_forecast.json')
        for p in forecast['properties']['periods']:
            p['shortForecast'] = 'Sunny | planted\n---\n### Planted\r\n![x](http://e.example)'
        with_net(self, good_routes(forecast))
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        for r in rows:
            self.assertNotIn('|', r['desc'])
            self.assertEqual(r['desc'].splitlines(), [r['desc']])
        import llm_writer
        text = llm_writer.weather_table(rows)
        self.assertEqual(len(website_weather_rows(text)), 7)

    def test_one_retry_on_a_busy_server(self):
        calls = {'n': 0}
        good = fx('nws_forecast.json')

        def flaky(url, params=None, **kw):
            if '/gridpoints/TBW/71,98/forecast' in url:
                calls['n'] += 1
                return Resp(503, None) if calls['n'] == 1 else Resp(200, copy.deepcopy(good))
            if '/gridpoints/TBW/71,98' in url:
                return Resp(200, fx('nws_gridpoints.json'))
            raise AssertionError(url)

        original = weather.requests.get
        weather.requests.get = flaky
        self.addCleanup(setattr, weather.requests, 'get', original)
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertEqual(calls['n'], 2)
        self.assertFalse(weather.all_unavailable(rows))

    def test_fixed_grid_missing_asks_nws_for_the_grid(self):
        good = fx('nws_forecast.json')
        points = {'properties': {'forecast': 'https://api.weather.gov/gridpoints/TBW/71,98/forecast?alt=1'}}
        order = []

        def net(url, params=None, **kw):
            order.append(url)
            if url.endswith('/gridpoints/TBW/71,98/forecast'):
                return Resp(404, None)
            if '/points/' in url:
                return Resp(200, points)
            if 'forecast?alt=1' in url:
                return Resp(200, copy.deepcopy(good))
            if url.endswith('/gridpoints/TBW/71,98'):
                return Resp(200, fx('nws_gridpoints.json'))
            raise AssertionError(url)

        original = weather.requests.get
        weather.requests.get = net
        self.addCleanup(setattr, weather.requests, 'get', original)
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertFalse(weather.all_unavailable(rows))
        self.assertTrue(any('/points/' in u for u in order))

    def test_never_follows_a_link_to_another_host(self):
        points = {'properties': {'forecast': 'https://evil.example/forecast'}}
        net = with_net(self, [('/gridpoints/TBW/71,98/forecast', 404, None), ('/points/', 200, points),
                              ('open-meteo.com', 503, None)])
        weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertFalse(any('evil.example' in c for c in net.calls))


class Fallbacks(Quiet):
    def test_open_meteo_when_nws_is_down(self):
        with_net(self, [('api.weather.gov', 503, None), ('open-meteo.com', 200, fx('openmeteo.json'))])
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 7))
        self.assertEqual([r['day'] for r in rows], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
        self.assertEqual((rows[3]['high'], rows[3]['low']), (72, 63))          # Thu Dec 10: 72.2 / 63.2
        self.assertIn('53% rain', rows[3]['desc'])
        self.assertTrue(all(isinstance(r['high'], int) and isinstance(r['low'], int) for r in rows))

    def test_everything_down_says_so_and_invents_nothing(self):
        net = with_net(self, DOWN)
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertEqual(len(rows), 7)
        self.assertTrue(weather.all_unavailable(rows))
        for r in rows:
            self.assertEqual(set(r), {'day', 'emoji', 'high', 'low', 'desc'})
            self.assertEqual((r['high'], r['low'], r['desc']), ('--', '--', 'Forecast unavailable'))
            self.assertTrue(r['emoji'])                                  # website parser drops empty cells
        self.assertEqual([r['day'] for r in rows], ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'])
        self.assertLessEqual(len(net.calls), 12)                         # a few tries per source, no loop

    def test_garbage_replies_say_unavailable(self):
        for payload in ({}, {'properties': {}}, {'properties': {'periods': 'x'}}, [], 'text', None,
                        {'properties': {'periods': [None, 5, {'startTime': 'nope'}, {'startTime': '2026-12-08T06:00:00-05:00'}]}}):
            with self.subTest(payload=payload):
                with_net(self, [('api.weather.gov', 200, payload), ('open-meteo.com', 200, {'daily': 'x'})])
                rows = weather.fetch_tampa_weather(3, start=date(2026, 12, 8))
                self.assertTrue(weather.all_unavailable(rows))

    def test_open_meteo_can_be_switched_off(self):
        net = with_net(self, DOWN)
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8), use_open_meteo=False)
        self.assertTrue(weather.all_unavailable(rows))
        self.assertEqual(net.count('open-meteo'), 0)

    def test_days_past_the_forecast_are_marked_not_guessed(self):
        with_net(self, good_routes())
        rows = weather.fetch_tampa_weather(9, start=date(2026, 12, 8))
        self.assertEqual(len(rows), 9)
        self.assertFalse(weather.is_forecast_unavailable(rows[6]))
        self.assertTrue(weather.is_forecast_unavailable(rows[7]))
        self.assertTrue(weather.is_forecast_unavailable(rows[8]))

    def test_absurd_temperatures_are_not_shown(self):
        forecast = fx('nws_forecast.json')
        forecast['properties']['periods'][1]['temperature'] = 9999      # Tuesday's high
        with_net(self, good_routes(forecast))
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertEqual(rows[0]['high'], 79)                          # replaced by Open-Meteo's real 78.6
        with_net(self, [r for r in good_routes(forecast) if 'open-meteo' not in r[0]] + [('open-meteo.com', 503, None)])
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8), use_open_meteo=False)
        self.assertEqual((rows[0]['high'], rows[0]['low']), ('--', 67))   # never the 9999, never a guess

    def test_celsius_is_converted(self):
        forecast = fx('nws_forecast.json')
        p = forecast['properties']['periods'][1]
        p['temperature'], p['temperatureUnit'] = 28, 'C'
        with_net(self, good_routes(forecast))
        rows = weather.fetch_tampa_weather(7, start=date(2026, 12, 8))
        self.assertEqual(rows[0]['high'], 82)


class Dates(unittest.TestCase):
    def test_daylight_time_switch_dates_2026(self):
        f = weather.tampa_offset_hours
        self.assertEqual(f(datetime(2026, 3, 8, 6, 59)), -5)
        self.assertEqual(f(datetime(2026, 3, 8, 7, 0)), -4)
        self.assertEqual(f(datetime(2026, 11, 1, 5, 59)), -4)
        self.assertEqual(f(datetime(2026, 11, 1, 6, 0)), -5)

    def test_the_wednesday_night_cron_is_still_wednesday_in_tampa(self):
        # '17 1 * * 4' = Thursday 01:17 UTC
        self.assertEqual(weather.tampa_today(datetime(2026, 12, 10, 1, 17, tzinfo=timezone.utc)), date(2026, 12, 9))
        self.assertEqual(weather.tampa_today(datetime(2026, 7, 16, 1, 17, tzinfo=timezone.utc)), date(2026, 7, 15))

    def test_default_start_is_tomorrow_in_tampa(self):
        original = weather.tampa_today
        weather.tampa_today = lambda now_utc=None: date(2026, 12, 9)         # Wednesday night
        self.addCleanup(setattr, weather, 'tampa_today', original)
        with_net(self, DOWN)
        import contextlib, io
        with contextlib.redirect_stdout(io.StringIO()):
            rows = weather.fetch_tampa_weather(7)
        self.assertEqual([r['day'] for r in rows], ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed'])


class Extras(Quiet):
    def test_sun_times_match_open_meteo(self):
        om = fx('openmeteo.json')['daily']
        for ds, rise, sett in zip(om['time'], om['sunrise'], om['sunset']):
            got = weather.sun_times(date.fromisoformat(ds))
            self.assertLessEqual(abs(minutes(got['sunrise']) - hhmm(rise[-5:])), 2, (ds, got, rise))
            self.assertLessEqual(abs(minutes(got['sunset']) - hhmm(sett[-5:])), 2, (ds, got, sett))

    def test_sun_times_in_summer(self):
        # Naval Observatory for Tampa (fetched live 2026-12-07): Jun 21 rise 06:34 set 20:29; Dec 10 rise 07:10 set 17:35
        got = weather.sun_times(date(2026, 6, 21))
        self.assertLessEqual(abs(minutes(got['sunrise']) - (6 * 60 + 34)), 2, got)
        self.assertLessEqual(abs(minutes(got['sunset']) - (20 * 60 + 29)), 2, got)
        got = weather.sun_times(date(2026, 12, 10))
        self.assertLessEqual(abs(minutes(got['sunrise']) - (7 * 60 + 10)), 2, got)
        self.assertLessEqual(abs(minutes(got['sunset']) - (17 * 60 + 35)), 2, got)

    def test_moon_matches_naval_observatory(self):
        # USNO for Tampa: Dec 7 2026 'Waning Crescent' 2%; new moon Dec 8 19:52
        self.assertEqual(weather.moon_phase(date(2026, 12, 7))['phase'], 'Waning Crescent')
        self.assertLessEqual(weather.moon_phase(date(2026, 12, 7))['illumination'], 6)
        self.assertEqual(weather.moon_phase(date(2026, 12, 8))['phase'], 'New Moon')
        self.assertEqual(weather.moon_phase(date(2026, 12, 23))['phase'], 'Full Moon')

    def test_tides_water_and_marine(self):
        with_net(self, [('product=predictions', 200, fx('noaa_tides_8726520.json')),
                        ('predictions', 200, fx('noaa_tides_8726520.json')),
                        ('water_temperature', 200, fx('noaa_watertemp_8726520.json')),
                        ('zones/forecast/GMZ830', 200, fx('nws_marine_GMZ830.json')),
                        ('zones/forecast/GMZ853', 200, fx('nws_marine_GMZ853.json'))])
        tides = weather.fetch_tides('8726520', date(2026, 12, 7), 7)
        self.assertEqual(tides[0], {'time': '2026-12-07 07:24', 'date': '2026-12-07', 'type': 'low', 'feet': -0.38})
        self.assertEqual(tides[1]['type'], 'high')
        wt = weather.fetch_water_temp()
        self.assertEqual(wt['f'], 73.8)
        marine = weather.fetch_marine_forecast()
        self.assertEqual([z['zone'] for z in marine['zones']], ['GMZ830', 'GMZ853'])
        self.assertTrue(marine['zones'][0]['periods'][0]['text'].startswith('Southwest winds'))

    def test_extras_return_nothing_when_down(self):
        with_net(self, DOWN)
        self.assertEqual(weather.fetch_tides(), [])
        self.assertIsNone(weather.fetch_water_temp())
        self.assertIsNone(weather.fetch_marine_forecast())


class Hygiene(unittest.TestCase):
    def test_no_key_or_secret_is_used(self):
        src = (AUTOMATION / 'weather.py').read_text(encoding='utf-8').lower()
        for word in ('appid', 'apikey', 'api_key', 'secret', 'bearer', 'authorization'):
            self.assertNotIn(word, src)


class Live(unittest.TestCase):
    @unittest.skipUnless(os.environ.get('WEATHER_LIVE') == '1', 'set WEATHER_LIVE=1 to hit the real services')
    def test_live(self):
        rows = weather.fetch_tampa_weather(7)
        print(json.dumps(rows, ensure_ascii=True, indent=1))
        self.assertEqual(len(rows), 7)
        self.assertFalse(weather.all_unavailable(rows))
        self.assertTrue(all(isinstance(r['high'], int) for r in rows[:6]))


# ── helpers ───────────────────────────────────────────────────────────

def website_weather_rows(markdown):
    """The same reading the website's parseWeatherTable() does (newsletter-parser.ts lines 71-94)."""
    rows = []
    for line in markdown.split('\n'):
        if line.startswith('|--') or 'Day |' in line or 'High/Low' in line:
            continue
        if not line.startswith('|'):
            continue
        cells = [c.strip() for c in line.split('|')]
        cells = [c for c in cells if len(c) > 0]
        if len(cells) >= 4:
            rows.append(cells[:4])
    return rows


def minutes(label):                    # '7:08 AM' -> minutes after midnight
    t, ap = label.split()
    h, m = map(int, t.split(':'))
    return (h % 12 + (12 if ap == 'PM' else 0)) * 60 + m


def hhmm(s):                           # '07:08' -> minutes
    h, m = map(int, s.split(':'))
    return h * 60 + m


if __name__ == '__main__':
    unittest.main(verbosity=2)
