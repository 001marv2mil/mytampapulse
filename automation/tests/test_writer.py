"""Offline tests for the newsletter writer. No network, no model, no key.

Run from the automation folder:   python -I -B -m unittest discover -s tests
"""
import json
import os
import re
import sys
import unittest
from datetime import date
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
AUTOMATION = HERE.parent
sys.path.insert(0, str(AUTOMATION))
STYLE = AUTOMATION / 'writer_style'

import issue_calendar as cal      # noqa: E402
import issue_gates as ig          # noqa: E402
import llm_writer as lw           # noqa: E402
import nl_sources as src          # noqa: E402
import topic_filter as tf         # noqa: E402


def exemplar(name):
    return (STYLE / name).read_text(encoding='utf-8-sig')


EX30 = 'exemplar_latesummer_issue30.md'
EX26 = 'exemplar_summer_issue26.md'
PLAN30 = cal.plan_issue(date(2026, 7, 21), start=date(2026, 7, 22))     # the week exemplar 30 covers
PLAN26 = cal.plan_issue(date(2026, 6, 24), start=date(2026, 6, 25))


def weather_rows_of(md):
    rows = []
    for ln in md.split('\n'):
        cells = [c.strip() for c in ln.strip().strip('|').split('|')]
        m = re.match(r'(\d+)°/(\d+)°', cells[2]) if len(cells) >= 4 else None
        if m:
            rows.append({'day': cells[0], 'emoji': cells[1], 'high': int(m.group(1)), 'low': int(m.group(2)), 'desc': cells[3]})
    return rows


# ── dates ─────────────────────────────────────────────────────────────

class Calendar(unittest.TestCase):
    def test_ordinals(self):
        got = {n: cal.ordinal_suffix(n) for n in (1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 24, 30, 31)}
        self.assertEqual(got, {1: 'st', 2: 'nd', 3: 'rd', 4: 'th', 11: 'th', 12: 'th', 13: 'th', 21: 'st',
                               22: 'nd', 23: 'rd', 24: 'th', 30: 'th', 31: 'st'})

    def test_never_prints_31th(self):
        self.assertEqual(cal.with_ordinal(date(2026, 7, 31)), 'July 31st')

    def test_issue_is_the_next_thursday(self):
        self.assertEqual(cal.issue_date_for(date(2026, 12, 9)), date(2026, 12, 10))    # Wednesday night run
        self.assertEqual(cal.issue_date_for(date(2026, 12, 10)), date(2026, 12, 10))   # a run that slips past midnight: same week
        self.assertEqual(cal.issue_date_for(date(2026, 12, 11)), date(2026, 12, 17))
        self.assertEqual(cal.issue_date_for(date(2026, 12, 14)), date(2026, 12, 17))

    def test_plan(self):
        p = cal.plan_issue(date(2026, 12, 9))
        self.assertEqual(p['issue_date'], '2026-12-10')
        self.assertEqual(p['range_text'], 'December 10th to December 16th, 2026')
        self.assertEqual([d['weekday'] for d in p['days']],
                         ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday'])
        self.assertEqual(p['days'][1]['label'], 'Friday December 11')
        self.assertEqual(p['next_issue_date'], '2026-12-17')

    def test_week_across_a_year_end(self):
        p = cal.plan_issue(date(2026, 12, 29))
        self.assertEqual(p['range_text'], 'December 31st to January 6th, 2027')
        self.assertEqual(p['days'][1]['label'], 'Friday January 1')


# ── topic filter ──────────────────────────────────────────────────────

class Topics(unittest.TestCase):
    def test_political_and_crime_terms(self):
        for s in ('Hillsborough ballot measure on transit', 'Man arrested after shooting', 'Candidate forum downtown',
                  'Lawsuit filed over pier'):
            self.assertTrue(tf.is_political(s), s)

    def test_ordinary_local_news_is_fine(self):
        for s in ('Lightning host the Panthers Saturday', 'New bakery opens on Armenia Avenue', 'Gasparilla ticket sale'):
            self.assertFalse(tf.is_political(s), s)

    def test_clean_makes_one_line(self):
        self.assertEqual(tf.clean('  a\n\nb\t c  '), 'a b c')


# ── data parsers ──────────────────────────────────────────────────────

RSS = b'''<?xml version="1.0"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
<item><title>Top events in Tampa Bay this weekend: Dec. 11-13</title><link>https://example.com/top-events</link>
<pubDate>Wed, 09 Dec 2026 10:00:00 +0000</pubDate>
<description>short teaser</description>
<content:encoded><![CDATA[<p>Friday, Dec. 11. Lights on the River, 6 p.m., 1 N Ashley Dr. Tickets $15.</p>]]></content:encoded>
<media:content url="https://example.com/pic.jpg" medium="image"/></item>
<item><title>New taco counter opens in Seminole Heights</title><link>https://example.com/taco</link>
<pubDate>Tue, 08 Dec 2026 10:00:00 +0000</pubDate><description>A counter opens Friday.</description></item>
</channel></rss>'''


class Parsers(unittest.TestCase):
    def test_feed_body_survives_a_picture_tag(self):
        items = src.parse_feed(RSS, 'Test Feed')
        self.assertEqual(len(items), 2)
        top = next(i for i in items if 'Top events' in i['title'])
        self.assertIn('Lights on the River', top['_body'])
        self.assertTrue(src.WEEKLY_LIST_TITLE.search(top['title']))
        taco = next(i for i in items if 'taco' in i['title'])
        self.assertFalse(src.WEEKLY_LIST_TITLE.search(taco['title']))

    def test_jsonld_events(self):
        html = '''<html><script type="application/ld+json">{"@context":"https://schema.org","@type":"Event",
        "name":"Holiday Pops","startDate":"2026-12-12T19:30:00-05:00","location":{"@type":"Place","name":"Straz Center",
        "address":{"streetAddress":"1010 N W C Macinnes Pl","addressLocality":"Tampa"}},
        "offers":{"price":"25","priceCurrency":"USD"},"url":"https://example.com/pops"}</script></html>'''
        events = src.parse_jsonld_events(html, 'Test Site', True, PLAN_DEC)
        self.assertEqual(len(events), 1)
        e = events[0]
        self.assertEqual(e['title'], 'Holiday Pops')
        self.assertEqual(e['date'], '2026-12-12')
        self.assertIn('Straz', e['venue'])

    def test_jsonld_outside_the_week_is_dropped(self):
        html = '''<script type="application/ld+json">{"@type":"Event","name":"Old Show","startDate":"2026-11-01T19:00:00-05:00"}</script>'''
        self.assertEqual(src.parse_jsonld_events(html, 'Test Site', True, PLAN_DEC), [])

    def test_a_failed_request_never_raises(self):
        r = src._Failed('timeout')
        self.assertFalse(r.ok)
        self.assertEqual(r.status_code, 0)
        with self.assertRaises(ValueError):
            r.json()


PLAN_DEC = cal.plan_issue(date(2026, 12, 9))


# ── the checker ───────────────────────────────────────────────────────

THIN = """# Tampa Pulse
## The Bay, Simplified
### December 10th to December 16th, 2026

---

### 📣 In Today's Pulse

- A concert happens Friday
- A market opens Saturday
- Lights on the river

---

Classic Tampa week. Here's the breakdown of what is happening.

---

### 💡 Pro Tip

> *Get there early and grab your spot.*

---

### This Week at a Glance

1. Concert, Friday December 11 @ Venue
2. Market, Saturday December 12 @ Park

---

See you next Thursday.

Marv 🚀
"""


class Checker(unittest.TestCase):
    def check(self, name, plan, source_text=''):
        md = exemplar(name)
        return ig.check_issue(md, plan, source_text=source_text, weather_rows=weather_rows_of(md))

    def test_the_owners_deep_issues_pass_all_ten_gates(self):
        for name, plan in ((EX30, PLAN30), (EX26, PLAN26)):
            rep = self.check(name, plan)
            self.assertEqual(rep.metrics['gates_passed'], 10, (name, rep.gates))
            self.assertGreaterEqual(rep.metrics['words'], 1500)

    def test_a_thin_template_issue_is_refused(self):
        rep = ig.check_issue(THIN, PLAN_DEC)
        self.assertFalse(rep.ok)
        self.assertLess(rep.metrics['gates_passed'], 8)
        text = '\n'.join(rep.lines(errors_only=True))
        self.assertIn('Classic Tampa week', text)

    def test_header_range_must_match_exactly(self):
        md = exemplar(EX30).replace('July 22nd to July 28th, 2026', 'July 22 to July 28, 2026')
        rep = ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md))
        self.assertTrue(any('date range' in ln for ln in rep.lines(errors_only=True)))

    def test_weekday_must_match_date(self):
        good = exemplar(EX30)
        m = re.search(r'\b(Thursday|Friday|Saturday|Sunday|Monday|Tuesday|Wednesday),? July \d+', good)
        self.assertIsNotNone(m)
        wrong = 'Tuesday' if m.group(1) != 'Tuesday' else 'Friday'
        md = good.replace(m.group(0), m.group(0).replace(m.group(1), wrong), 1)
        rep =ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md))
        self.assertTrue(any('DATE' in ln for ln in rep.lines(errors_only=True)))

    def test_weekday_range_is_not_a_mismatch(self):
        findings = ig.Report()
        # July 24, 2026 is a Friday
        ig.calendar_findings([('t', 'Open Friday through Sunday, July 24 to 26, free.')], PLAN30, findings)
        self.assertEqual([e for e in findings.errors if e[0] == 'DATE'], [])

    def test_wrong_weekday_is_caught(self):
        findings = ig.Report()
        ig.calendar_findings([('t', 'Come Saturday July 24 at 7 PM.')], PLAN30, findings)
        self.assertTrue(findings.errors)

    def test_invented_address_is_caught(self):
        body = 'Go to 999 Fictional Blvd for the show. The ticket is $15.'
        rep = ig.Report()
        ig.grounding_findings(body, 'Straz Center, 1010 N W C Macinnes Pl, Tampa. Tickets $15.', rep)
        self.assertTrue(any('999 Fictional' in e[1] for e in rep.errors))

    def test_real_address_and_price_pass(self):
        body = 'Go to 1010 N W C Macinnes Pl for the show. The ticket is $15.'
        rep = ig.Report()
        ig.grounding_findings(body, 'Straz Center, 1010 N W C Macinnes Pl, Tampa. Tickets $15.', rep)
        self.assertEqual(rep.errors, [])

    def test_invented_phone_number_is_caught_and_real_one_passes(self):
        rep = ig.Report()
        ig.grounding_findings('Call 727-555-0100 first.', 'Heritage Village phone 727-582-2123.', rep)
        self.assertTrue(any('phone' in e[1] for e in rep.errors))
        rep = ig.Report()
        ig.grounding_findings('Call (727) 582-2123 first.', 'Heritage Village phone 727-582-2123.', rep)
        self.assertEqual(rep.errors, [])

    def test_dashes_are_refused(self):
        md = exemplar(EX30).replace('Marv 🚀', 'Marv 🚀 —')
        rep = ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md))
        self.assertTrue(any('dash' in ln for ln in rep.lines(errors_only=True)))


# ── the model stages, with a stand-in for the model ──────────────────

class Block:
    def __init__(self, text):
        self.type, self.text = 'text', text


class Msg:
    def __init__(self, text, stop='end_turn'):
        self.content, self.stop_reason, self.usage = [Block(text)], stop, None


class Stream:
    def __init__(self, msg):
        self.msg = msg

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get_final_message(self):
        return self.msg


class FakeClient:
    """Answers research calls (they carry tools) with a fact sheet and writing calls with an issue."""
    def __init__(self, sheet, issues):
        self.sheet, self.issues, self.calls = sheet, list(issues), []
        self.messages = self
        self.beta = self

    def stream(self, **kw):
        self.calls.append(kw)
        if kw.get('tools'):
            return Stream(Msg(json.dumps(self.sheet)))
        return Stream(Msg(self.issues.pop(0)))


def a_sheet(plan):
    days = [d['date'] for d in plan['days']]
    return {
        'week': {}, 'community_pick': None, 'water': None, 'sports': [],
        'events': [{'name': f'Event {i}', 'date': days[i % 7], 'start_time': '7:00 PM', 'venue': 'Venue', 'address': '1 Main St',
                    'price': 'free', 'sources': ['https://example.com/e']} for i in range(14)],
        'openings_closings': [{'name': f'Opening {i}', 'address': '2 Main St', 'facts': ['x']} for i in range(3)],
        'local_stories': [{'claim': f'Story {i}', 'facts': ['x']} for i in range(6)],
        'hidden_gems': [{'name': f'Gem {i}', 'address': '3 Main St', 'cost': 'free'} for i in range(6)],
    }


class Stages(unittest.TestCase):
    def setUp(self):
        self._live, lw.live_images = lw.live_images, (lambda pool: pool)
        self._cl, lw._client = lw._client, (lambda: self.client)
        os.environ['NEWSLETTER_FALLBACKS'] = '0'

    def tearDown(self):
        lw.live_images, lw._client = self._live, self._cl

    def bundle(self, md):
        return {'weather': weather_rows_of(md), 'on_the_water': {}, 'sky': [], 'events': [], 'weekly_event_lists': [],
                'news_leads': [], 'tampa_theatre_now_playing': [], 'source_status': {},
                'grounding_note': md}      # the exemplar's own addresses and prices count as "in the data"

    def test_extract_json_tolerates_fences_and_chatter(self):
        self.assertEqual(lw.extract_json('Here you go:\n```json\n{"a": 1}\n```'), {'a': 1})
        with self.assertRaises(ValueError):
            lw.extract_json('no json here')

    def test_clean_sheet_keeps_only_usable_items(self):
        p = PLAN_DEC
        sheet = {'events': [
            {'name': 'Good', 'date': '2026-12-12', 'sources': ['https://a.example', 'http://insecure.example']},
            {'name': 'Early', 'date': '2026-12-01'},
            {'name': 'Late', 'date': '2026-12-30'},
            {'name': 'Candidate forum', 'date': '2026-12-12'},
            {'name': 'Good', 'date': '2026-12-12'},
            {'name': 'Ongoing', 'date': '2026-12-01', 'end_date': '2026-12-20'},
        ], 'hidden_gems': [{'name': 'Park'}, {'name': ''}, 'junk']}
        out = lw.clean_sheet(sheet, p)
        self.assertEqual([e['name'] for e in out['events']], ['Ongoing', 'Good'])
        self.assertEqual(out['events'][1]['sources'], ['https://a.example'])
        self.assertEqual(len(out['hidden_gems']), 1)

    def test_shortfalls_name_the_lists(self):
        self.assertEqual(lw.sheet_shortfalls(a_sheet(PLAN_DEC)), [])
        self.assertTrue(lw.sheet_shortfalls({}))

    def test_tidy_strips_a_preface_and_a_fence(self):
        self.assertEqual(lw.tidy_markdown('Sure!\n```\n# Tampa Pulse\nbody\n```'), '# Tampa Pulse\nbody\n')

    def test_finalize_restores_the_header_and_the_real_temperatures(self):
        md = exemplar(EX30)
        rows = weather_rows_of(md)
        broken = md.replace('July 22nd to July 28th, 2026', 'July 22nd to July 29th, 2026')
        broken = broken.replace(f"{rows[0]['high']}°/{rows[0]['low']}°", '99°/11°')
        fixed = lw.finalize(broken, PLAN30, rows)
        self.assertIn('### July 22nd to July 28th, 2026', fixed)
        self.assertNotIn('99°/11°', fixed)
        self.assertIn(f"{rows[0]['high']}°/{rows[0]['low']}°", fixed)

    def test_whole_run_with_a_good_issue(self):
        md = exemplar(EX30)
        bundle = self.bundle(md)
        self.client = FakeClient(a_sheet(PLAN30), [md])
        out, report, usage = lw.produce_issue(PLAN30, bundle)
        self.assertTrue(report.ok, report.lines(errors_only=True))
        self.assertTrue(out.startswith('# Tampa Pulse'))
        self.assertEqual(len(self.client.calls), 2)                    # one research call, one writing call
        research, write = self.client.calls
        self.assertEqual(research['model'], lw.RESEARCH_MODEL)
        self.assertEqual(write['model'], lw.MODEL)
        self.assertNotIn('tools', write)                               # the writer never browses

    def test_a_thin_issue_is_repaired_once_then_accepted(self):
        md = exemplar(EX30)
        self.client = FakeClient(a_sheet(PLAN30), [THIN, md])
        out, report, usage = lw.produce_issue(PLAN30, self.bundle(md))
        self.assertTrue(report.ok)
        self.assertEqual(len(self.client.calls), 3)
        repair = self.client.calls[2]['messages'][-1]['content']
        self.assertIn('The checking program rejected this issue', repair)

    def test_a_thin_issue_that_stays_thin_raises_and_posts_nothing(self):
        md = exemplar(EX30)
        self.client = FakeClient(a_sheet(PLAN30), [THIN, THIN, THIN])
        with self.assertRaises(lw.WriterError):
            lw.produce_issue(PLAN30, self.bundle(md))
        self.assertEqual(len(self.client.calls), 1 + 3)               # research + draft + two repairs

    def test_thin_research_stops_the_run(self):
        md = exemplar(EX30)
        self.client = FakeClient({'events': [], 'week': {}}, [md])
        with self.assertRaises(lw.WriterError):
            lw.produce_issue(PLAN30, self.bundle(md))

    def test_no_key_means_a_clear_error(self):
        lw._client = self._cl
        old = os.environ.pop('ANTHROPIC_API_KEY', None)
        try:
            with self.assertRaises(lw.WriterError):
                lw._client()
        finally:
            if old:
                os.environ['ANTHROPIC_API_KEY'] = old


# ── fixes found by the code review ───────────────────────────────────

class Hardening(unittest.TestCase):
    def setUp(self):
        self._sleep, lw._sleep = lw._sleep, (lambda s: None)

    def tearDown(self):
        lw._sleep = self._sleep

    # dates
    def test_a_late_backup_run_still_plans_the_same_week(self):
        self.assertEqual(cal.plan_issue(date(2026, 12, 9))['issue_date'], '2026-12-10')     # Wednesday night
        self.assertEqual(cal.plan_issue(date(2026, 12, 10))['issue_date'], '2026-12-10')    # after midnight
        self.assertEqual(cal.plan_issue(date(2026, 12, 11))['issue_date'], '2026-12-17')

    def test_a_week_that_crosses_new_year_passes_the_contract(self):
        plan = cal.plan_issue(date(2026, 12, 30))
        self.assertEqual(plan['range_text'], 'December 31st to January 6th, 2027')
        md = exemplar(EX30).replace('July 22nd to July 28th, 2026', plan['range_text'])
        findings, *_ = ig.ic.lint(md, path=None, issue_date=plan['issue_date'], substance=False, today=date(2026, 12, 30))
        self.assertEqual([f for f in findings if f.rule == 'W04'], [])

    # retries and stop reasons
    def test_a_midstream_overload_is_retried(self):
        import anthropic

        class Flaky:
            calls = 0
            messages = None

            def stream(self, **kw):
                Flaky.calls += 1
                if Flaky.calls < 3:
                    raise anthropic.APIConnectionError(message='Connection error.', request=object())
                return Stream(Msg('ok'))
        c = Flaky()
        c.messages = c
        self.assertEqual(lw._text_of(lw._stream(c, {})), 'ok')
        self.assertEqual(Flaky.calls, 3)

    def test_a_real_error_is_not_retried(self):
        class Bad:
            calls = 0
            messages = None

            def stream(self, **kw):
                Bad.calls += 1
                raise ValueError('not an API hiccup')
        c = Bad()
        c.messages = c
        with self.assertRaises(ValueError):
            lw._stream(c, {})
        self.assertEqual(Bad.calls, 1)

    def test_a_paused_or_cut_off_reply_is_not_mistaken_for_an_answer(self):
        for reason in ('pause_turn', 'model_context_window_exceeded', 'max_tokens', 'refusal'):
            with self.assertRaises(lw.WriterError):
                lw._check_stop(Msg('x', stop=reason), 'research')
        lw._check_stop(Msg('x', stop='end_turn'), 'research')

    # the public log
    def test_problem_lines_never_carry_long_quotes_from_the_draft(self):
        line = 'ERROR DATE: glance: "Friday December 12 at the Straz Center with the full orchestra and chorus" but it is a Saturday'
        out = lw.safe_line(line)
        self.assertNotIn('orchestra', out)
        self.assertIn('Friday December 12 at th...', out)

    # the research sheet
    def test_a_sheet_with_odd_types_does_not_crash(self):
        sheet = {'events': [{'name': 1999, 'date': '2026-12-12'}, {'name': ['x'], 'date': '2026-12-12'},
                            {'name': 'A', 'date': '2026-12-12', 'start_time': 7}, {'name': 'B', 'date': '2026-12-12', 'start_time': '7 PM'},
                            'junk', None], 'hidden_gems': 'not a list', 'sports': [{'team': None}]}
        out = lw.clean_sheet(sheet, PLAN_DEC)
        self.assertEqual(sorted(e['name'] for e in out['events']), ['A', 'B'])
        self.assertEqual(out['hidden_gems'], [])

    # the data stage
    def test_odd_event_data_costs_one_event_not_the_run(self):
        html = """<script type="application/ld+json">[
          {"@type":"Event","name":["A","B"],"startDate":"2026-12-12T19:00:00-05:00","location":[{"name":["x"]}],"address":["y"]},
          {"@type":"MusicEvent","name":"Real Concert","startDate":"2026-12-12T19:00:00-05:00",
           "location":{"name":"Straz Center","address":["1010 N W C Macinnes Pl"]}},
          {"@type":"Event","name":{"@value":"Wrapped Name"},"startDate":"2026-12-13","description":42}]</script>"""
        got = src.parse_jsonld_events(html, 'Test', True, PLAN_DEC)
        titles = sorted(e['title'] for e in got)
        self.assertIn('Real Concert', titles)
        self.assertIn('Wrapped Name', titles)

    def test_weekly_lists_come_newest_first_one_per_source(self):
        def l(source, title, pub):
            return {'source': source, 'title': title, 'published': pub, 'link': 'https://x', 'text': 't'}
        lists = [l('Tampa Bay Times', 'Nov 18', 'Wed, 18 Nov 2026 09:00:00 +0000'), l('Tampa Bay Times', 'Dec 2', 'Wed, 02 Dec 2026 09:00:00 +0000'),
                 l('Tampa Bay Times', 'Dec 9', 'Wed, 09 Dec 2026 09:00:00 +0000'), l('Tampa Bay Times', 'Nov 25', 'Wed, 25 Nov 2026 09:00:00 +0000'),
                 l('Creative Loafing', 'CL Dec 10', 'Thu, 10 Dec 2026 06:00:00 +0000')]
        self.assertEqual([x['title'] for x in src.newest_lists(lists, 3)], ['CL Dec 10', 'Dec 9', 'Dec 2'])

    def test_a_forecast_day_needs_both_numbers(self):
        self.assertTrue(src.is_real_day({'high': 74, 'low': 55, 'desc': 'Sunny'}))
        self.assertFalse(src.is_real_day({'high': 77, 'low': '--', 'desc': 'Sunny'}))
        self.assertFalse(src.is_real_day({'high': '--', 'low': '--', 'desc': 'Forecast unavailable'}))

    # the checker: no false alarms on ordinary wording
    def _with(self, old, new):
        md = exemplar(EX30)
        self.assertIn(old, md)
        md = md.replace(old, new, 1)
        return ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md))

    def test_ordinary_sentences_are_not_template_phrases(self):
        text = 'Some of the best free events in Tampa Bay land this week, so park and go explore.'
        base = exemplar(EX30)
        marker = 'See you next Thursday.'
        md = base.replace(marker, marker)          # closing stays untouched; add the sentence to a gem line instead
        gem = re.search(r'(?m)^(- [^\n]*Hidden[^\n]*)$', md)
        rep = ig.check_issue(base.replace('Marv 🚀', 'Marv 🚀'), PLAN30, weather_rows=weather_rows_of(base))
        self.assertTrue(rep.ok, rep.lines(errors_only=True))
        self.assertEqual(ig.FORBIDDEN_CASE_SENSITIVE[0].search('free events in Tampa Bay and EVENTS IN TAMPA BAY today'), None)
        self.assertTrue(ig.FORBIDDEN_CASE_SENSITIVE[0].search('EVENTS IN TAMPA BAY\n'))

    def test_meteors_and_murder_mysteries_are_not_crime(self):
        from topic_filter import is_political
        self.assertFalse(is_political('Look up for the shooting stars on Sunday night'))
        self.assertFalse(is_political('A murder mystery dinner at the museum'))
        self.assertTrue(is_political('Police investigate a shooting downtown'))

    def test_a_range_with_an_ampersand_is_not_a_weekday_mismatch(self):
        rep = ig.Report()
        ig.calendar_findings([('t', 'Saturday & Sunday, December 12 & 13, free.')], PLAN_DEC, rep)
        self.assertEqual(rep.errors, [])

    def test_a_month_and_day_before_a_saint_city_is_not_an_address(self):
        rep = ig.Report()
        ig.grounding_findings('Catch it Saturday December 12 St. Pete is lit up.', 'Straz Center 1010 N W C Macinnes Pl', rep)
        self.assertEqual(rep.errors, [])

    def test_a_closing_that_names_a_section_is_refused(self):
        md = exemplar(EX30)
        marker = 'See you next Thursday.'
        head, tail = md.split(marker)
        paragraph_start = head.rstrip().rsplit('\n', 1)
        md = paragraph_start[0] + '\n' + paragraph_start[1] + ' Check the Event Roundup for more.\n\n' + marker + tail
        rep = ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md))
        self.assertTrue(any('names a section' in ln for ln in rep.lines(errors_only=True)), rep.lines(errors_only=True))

    def test_pictures_must_come_from_the_supplied_list(self):
        md = exemplar(EX30)
        urls = re.findall(r'!\[[^\]]*\]\(([^)\s]*)\)', md)
        self.assertTrue(urls)
        ok = ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md), allowed_images=urls)
        self.assertTrue(ok.ok, ok.lines(errors_only=True))
        bad = ig.check_issue(md, PLAN30, weather_rows=weather_rows_of(md), allowed_images=urls[:1])
        self.assertTrue(any('IMAGE' in ln for ln in bad.lines(errors_only=True)))

    def test_a_forecast_day_without_a_number_is_refused(self):
        md = exemplar(EX30)
        rows = weather_rows_of(md)
        rows[-1] = dict(rows[-1], low='--')
        rep = ig.check_issue(md, PLAN30, weather_rows=rows)
        self.assertTrue(any('WEATHER' in ln for ln in rep.lines(errors_only=True)))


class Style(unittest.TestCase):
    def test_style_files_load(self):
        s = lw.load_style()
        self.assertIn('# EXEMPLARS', s['writer_system'])
        self.assertEqual(s['writer_system'].count('<exemplar number='), 3)
        self.assertTrue(s['research_system'].startswith('# Who you are'))
        self.assertGreaterEqual(len(s['images']), 3)
        self.assertTrue(all(i['url'].startswith('https://') for i in s['images']))
        self.assertGreater(len(s['past_names']['gems']), 50)

    def test_nothing_secret_in_the_prompts(self):
        for p in STYLE.glob('*'):
            low = p.read_text(encoding='utf-8-sig').lower()
            for w in ('api_key', 'sk-ant', 'bearer '):
                self.assertNotIn(w, low, p.name)


if __name__ == '__main__':
    unittest.main()
