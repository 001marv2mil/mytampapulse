"""Text from outside sources must not change the shape of a draft.

The website reads a draft line by line, so a title or venue with line breaks
could add a section of its own, such as a banner picture with a link. From the
repo root:

    python tests/newsletter/writer_outside_text_test.py

Runs the writer's real fetch_*() functions and generate_newsletter() on made-up
replies. Nothing touches the network and no package needs to be installed.
"""
import contextlib
import importlib.util
import io
import os
import random
import re
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.dont_write_bytecode = True  # leave no __pycache__ in the repo

# Stand-ins for the packages the writer imports.
requests = types.ModuleType('requests')
requests.get = None
dotenv = types.ModuleType('dotenv')
dotenv.load_dotenv = lambda *args, **kwargs: None


class Element:
    """The little of a BeautifulSoup tag that scrape_page() uses."""

    def __init__(self, name, text='', children=(), **attrs):
        self.name, self.text, self.children, self.attrs = name, text, list(children), attrs

    def find(self, names):
        names = [names] if isinstance(names, str) else names
        return next((child for child in self.children if child.name in names), None)

    def get_text(self):
        return self.text

    def get(self, key, default=None):
        return self.attrs.get(key, default)


class Soup:
    def __init__(self, page, parser):
        self.page = page

    def select(self, selector):
        return self.page if selector == 'article' else []


bs4 = types.ModuleType('bs4')
bs4.BeautifulSoup = Soup
sys.modules['requests'] = requests
sys.modules['dotenv'] = dotenv
sys.modules['bs4'] = bs4

OUTPUT = tempfile.TemporaryDirectory()
os.environ['NEWSLETTER_OUTPUT_DIR'] = OUTPUT.name

SOURCE = Path(__file__).resolve().parents[2] / 'automation' / 'generate_newsletter.py'
spec = importlib.util.spec_from_file_location('generate_newsletter', SOURCE)
writer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(writer)

# What the attacker wants in the draft: a section holding a linked banner.
PARTS = ['Jazz', '---', '[![Win](https://x.test/a.png)](https://x.test/pay)', '---', '### Planted']
# The same words on one line, which is all that may ever reach a draft.
FLAT = ' '.join(PARTS)
# An ordinary title for comparison (scraped titles under 8 characters are skipped).
HARMLESS = 'Jazz night'
# Everything a reader of the draft might treat as the end of a line.
BREAKS = ['\n\n', '\r\n\r\n', '\r', ' ', ' ', '\x0b', '\x0c', '\x85', ' \n\t\n ']


def hostile(br='\n\n'):
    return br + br.join(PARTS) + br


class Reply:
    status_code = 200

    def __init__(self, payload=None, page=None):
        self.payload, self.text = payload, page

    def json(self):
        return self.payload


def serve(**reply):
    writer.requests.get = lambda url, **kwargs: Reply(**reply)


WEATHER = [{'day': day, 'emoji': '☀️', 'high': 78, 'low': 60, 'desc': 'Sunny'}
           for day in ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']]


def draft(events=(), reddit=(), local=(), weather=WEATHER):
    random.seed(1)  # same opener, closer and fallback picks every time
    path = writer.generate_newsletter(list(events), list(reddit), list(local), weather)
    # read_bytes, so a stray carriage return is not quietly turned into "\n"
    return path.read_bytes().decode('utf-8').replace(os.linesep, '\n')


def sections(text):
    """Split the way the website's parser does, and give each first line."""
    return [part.strip().split('\n')[0] for part in re.split(r'\r?\n---\r?\n', text)]


# One record from each source, with the given text in every outside field.

def ticketmaster(title, venue):
    return {'name': title, '_embedded': {'venues': [{'name': venue}]},
            'dates': {'start': {'localDate': '2026-12-05', 'localTime': '19:00:00'}},
            'priceRanges': [{'min': 20, 'max': 40}]}


def eventbrite(title, venue, description):
    return {'name': {'text': title}, 'venue': {'name': venue},
            'start': {'local': '2026-12-05T19:00:00'}, 'description': {'text': description}}


def reddit(title, selftext='', flair='', score=100):
    return {'data': {'title': title, 'selftext': selftext, 'link_flair_text': flair,
                     'score': score, 'num_comments': 10}}


def article(title, description):
    return Element('article', children=[
        Element('h2', title), Element('a', title, href='/story'), Element('p', description)])


def from_ticketmaster(*events):
    serve(payload={'_embedded': {'events': list(events)}})
    return writer.fetch_ticketmaster()


def from_eventbrite(*events):
    serve(payload={'events': list(events)})
    return writer.fetch_eventbrite()


def from_reddit(*posts):
    serve(payload={'data': {'children': list(posts)}})
    return writer.fetch_reddit('tampa')


def from_page(fetch, *elements):
    serve(page=list(elements))
    return fetch()


def from_weather(*days):
    serve(payload={'list': list(days)})
    return writer.fetch_weather()


class Quiet(unittest.TestCase):
    def setUp(self):
        writer.TM_KEY = writer.EB_TOKEN = writer.WEATHER_KEY = 'not-a-real-key'
        # The writer logs emoji, which a Windows console may not be able to print.
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)


class HostileText(Quiet):
    def assert_same_shape(self, make):
        """make(text) builds a draft with `text` in the outside fields."""
        harmless = make(HARMLESS)
        flat = make(FLAT)
        for br in BREAKS:
            with self.subTest(line_break=repr(br)):
                text = make(hostile(br))
                self.assertIn('planted', text.lower(), 'the hostile text never reached the draft')
                # No line more than a harmless title gives, and none of a new kind.
                self.assertEqual(len(text.splitlines()), len(harmless.splitlines()))
                self.assertEqual(len(sections(text)), len(sections(harmless)))
                self.assertFalse([l for l in text.lower().splitlines()
                                  if l.lstrip().startswith(('[', '!', '### planted'))])
                # Exactly what the same words on one line would have given.
                self.assertEqual(text.lower(), flat.lower())

    def test_each_source_hands_over_one_line(self):
        # Checked on what the fetchers return, before generate_newsletter() sees it.
        for br in BREAKS:
            text = hostile(br)
            with self.subTest(line_break=repr(br)):
                [show] = from_ticketmaster(ticketmaster(text, text))
                self.assertEqual((show['title'], show['venue']), (FLAT, FLAT))
                [fair] = from_eventbrite(eventbrite(text, text, text))
                self.assertEqual((fair['title'], fair['venue'], fair['description']),
                                 (FLAT, FLAT, FLAT))
                [post] = from_reddit(reddit(text, text, text))
                self.assertEqual((post['title'], post['description'], post['flair']),
                                 (FLAT, FLAT, FLAT))
                for fetch in (writer.fetch_creative_loafing, writer.fetch_tampa_theatre):
                    [story] = from_page(fetch, article(text, text))
                    self.assertEqual((story['title'], story['description']), (FLAT, FLAT))
                [listed] = from_page(writer.fetch_all_venues, article(text, text))
                self.assertEqual(listed['title'], FLAT)
                [day] = from_weather({'dt': 1_796_400_000, 'weather': [{'description': text}]})
                self.assertEqual(day['desc'], FLAT.capitalize())

    def test_ticketmaster(self):
        self.assert_same_shape(lambda text: draft(
            events=from_ticketmaster(ticketmaster(text, text))))

    def test_ticketmaster_date_and_time_it_cannot_read(self):
        def make(text):
            event = ticketmaster('Jazz', 'Straz Center')
            event['dates'] = {'start': {'localDate': text, 'localTime': text}}
            return draft(events=from_ticketmaster(event))

        harmless = make(HARMLESS)
        text = make(hostile())
        self.assertEqual(len(text.splitlines()), len(harmless.splitlines()))
        self.assertEqual(text, make(FLAT))

    def test_eventbrite(self):
        self.assert_same_shape(lambda text: draft(
            events=from_eventbrite(eventbrite(text, text, text))))

    def test_reddit(self):
        self.assert_same_shape(lambda text: draft(
            reddit=from_reddit(reddit(text, text, text))))

    def test_reddit_line_breaks_written_as_codes(self):
        posts = from_reddit(reddit('Jazz&#10;&#10;---&#13;&#x2028;Planted', 'a&#10;b'))
        self.assertEqual([(p['title'], p['description']) for p in posts],
                         [('Jazz --- Planted', 'a b')])

    def test_scraped_pages(self):
        for fetch in (writer.fetch_creative_loafing, writer.fetch_visit_tampa_bay,
                      writer.fetch_tampa_bay_times, writer.fetch_thats_so_tampa,
                      writer.fetch_813_area):
            with self.subTest(source=fetch.__name__):
                self.assert_same_shape(lambda text: draft(
                    local=from_page(fetch, article(text, text))))

    def test_venue_pages(self):
        self.assert_same_shape(lambda text: draft(
            events=from_page(writer.fetch_all_venues, article(text, text))))

    def test_weather_description(self):
        def make(text):
            day = {'dt': 1_796_400_000, 'temp': {'max': 80, 'min': 60},
                   'weather': [{'main': text, 'description': text}]}
            return draft(weather=from_weather(day))

        self.assert_same_shape(make)

    def test_a_source_that_does_not_clean_its_own_text(self):
        def make(text):
            item = {'title': text, 'venue': text, 'description': text, 'score': 100}
            return draft(events=[item], reddit=[dict(item, title=text + ' two')],
                         local=[dict(item, title=text + ' three')])

        harmless = make(HARMLESS)
        for br in BREAKS:
            with self.subTest(line_break=repr(br)):
                text = make(hostile(br))
                self.assertEqual(len(text.splitlines()), len(harmless.splitlines()))
                self.assertEqual(len(sections(text)), len(sections(harmless)))
                self.assertFalse([l for l in text.splitlines()
                                  if l.lstrip().startswith(('[', '!', '### Planted'))])

    def test_the_whole_run(self):
        """main() with every source answering with hostile text at once."""
        def get(url, **kwargs):
            if 'ticketmaster' in url:
                return Reply({'_embedded': {'events': [ticketmaster(hostile(), hostile())]}})
            if 'eventbrite' in url:
                return Reply({'events': [eventbrite(hostile('\r'), hostile(), hostile())]})
            if 'reddit' in url:
                return Reply({'data': {'children': [reddit(hostile(), hostile())]}})
            if 'openweathermap' in url:
                return Reply({'list': [{'dt': 1_796_400_000,
                                        'weather': [{'description': hostile()}]}]})
            return Reply(page=[article(hostile(), hostile())])

        writer.requests.get = get
        for old in Path(OUTPUT.name).glob('draft-*.md'):
            old.unlink()
        random.seed(1)
        writer.main()
        [path] = Path(OUTPUT.name).glob('draft-*.md')
        text = path.read_text(encoding='utf-8')
        self.assertIn('Planted', text)
        self.assertEqual([s for s in sections(text) if s.startswith(('[', '!', '### Planted'))], [])
        self.assertEqual([l for l in text.splitlines()
                          if l.lstrip().startswith(('[', '!', '### Planted', '---['))], [])
        headings = [l for l in text.splitlines() if l.startswith('### ')]
        self.assertEqual(len(headings), 9)  # date, then the writer's own eight


class MissingValues(Quiet):
    """A null or missing value must not lose the rest of that source's results."""

    def test_ticketmaster(self):
        def event(title, **parts):
            return dict({'name': title}, **parts)

        found = from_ticketmaster(
            ticketmaster('First show', 'Straz Center'),
            None,
            {},
            event(None),
            event('A', _embedded=None),
            event('B', _embedded={'venues': None}),
            event('C', _embedded={'venues': [None]}),
            event('D', _embedded={'venues': [{'name': None}]}),
            event('E', dates=None),
            event('F', dates={'start': None}),
            event('G', dates={'start': {'localDate': None, 'localTime': None}}),
            event('H', priceRanges=None),
            event('I', priceRanges=[None]),
            event('J', priceRanges=[{'min': None, 'max': None}]),
            event('K', classifications=None),
            event('L', classifications=[None]),
            event('M', classifications=[{'segment': None}]),
            ticketmaster('Last show', 'Straz Center'),
        )
        self.assertEqual([e['title'] for e in found],
                         ['First show', *'ABCDEFGHIJKLM', 'Last show'])
        self.assertEqual({e['venue'] for e in found[1:-1]}, {''})
        self.assertEqual(found[-1]['venue'], 'Straz Center')
        draft(events=found)

    def test_eventbrite(self):
        def event(title, **parts):
            return dict({'name': {'text': title}}, **parts)

        found = from_eventbrite(
            eventbrite('First show', 'Armature Works', 'Food.'),
            None,
            {},
            {'name': None},
            event(None),
            event('A', venue=None),
            event('B', venue={'name': None}),
            event('C', start=None),
            event('D', start={'local': None}),
            event('E', description=None),
            event('F', description={'text': None}),
            eventbrite('Last show', 'Armature Works', 'Music.'),
        )
        self.assertEqual([e['title'] for e in found], ['First show', *'ABCDEF', 'Last show'])
        for e in found[1:-1]:
            self.assertEqual((e['venue'], e['date'], e['description']), ('', '', ''))
        self.assertEqual(found[-1]['description'], 'Music.')
        self.assertNotIn('None', draft(events=found))

    def test_reddit(self):
        def post(title, **parts):
            return {'data': dict({'title': title, 'score': 100, 'num_comments': 1}, **parts)}

        found = from_reddit(
            reddit('First post', score=900),
            None,
            {},
            {'data': None},
            post(None),
            post('No score', score=None),
            post('A', num_comments=None),
            post('B', selftext=None),
            post('C', link_flair_text=None),
            {'data': {'title': 'D', 'score': 100}},
            reddit('Last post', score=50),
        )
        self.assertEqual(sorted(p['title'] for p in found),
                         ['A', 'B', 'C', 'D', 'First post', 'Last post'])
        self.assertNotIn('None', draft(reddit=found))

    def test_a_scraped_item_without_heading_link_or_text(self):
        found = from_page(
            writer.fetch_creative_loafing,
            Element('article'),
            Element('article', children=[Element('h2', 'Riverwalk night market')]),
            article('Gasparilla music weekend', 'Bring a chair.'),
        )
        self.assertEqual([i['title'] for i in found],
                         ['Riverwalk night market', 'Gasparilla music weekend'])

    def test_a_scraped_link_that_cannot_be_read(self):
        # urljoin() raises on this one, which used to end the whole weekly run.
        broken = Element('article', children=[
            Element('h2', 'Riverwalk night market'), Element('a', 'Tickets', href='//[broken')])
        found = from_page(writer.fetch_creative_loafing, broken,
                          article('Gasparilla music weekend', 'Bring a chair.'))
        self.assertEqual([(i['title'], i['url']) for i in found],
                         [('Riverwalk night market', ''),
                          ('Gasparilla music weekend', 'https://www.cltampa.com/story')])

    def test_one_bad_venue_item_does_not_lose_that_venue(self):
        original = writer.fetch_straz_center
        self.addCleanup(setattr, writer, 'fetch_straz_center', original)
        writer.fetch_straz_center = lambda: [
            {'source': 'Straz Center', 'title': None},
            {'source': 'Straz Center'},
            {'source': 'Straz Center', 'title': 'Evening\nof strings'},
        ]
        serve(page=[])
        self.assertEqual([i['title'] for i in writer.fetch_all_venues()], ['Evening of strings'])

    def test_weather_keeps_the_real_forecast(self):
        def day(**parts):
            return dict({'dt': 1_796_400_000, 'temp': {'max': 71, 'min': 52}}, **parts)

        found = from_weather(
            day(weather=[{'main': 'Rain', 'description': 'light rain'}]),
            day(weather=[{'main': None, 'description': None}]),
            day(weather=[None]),
            day(weather=[]),
            day(weather=None),
            day(temp=None),
            day(temp={'max': None, 'min': None}),
        )
        self.assertEqual([d['desc'] for d in found],
                         ['Light rain', 'Sunny', 'Sunny', 'Sunny', 'Sunny', 'Sunny', 'Sunny'])
        # 85 and 65 are what the writer already used for a missing temperature.
        self.assertEqual([(d['high'], d['low']) for d in found], [(71, 52)] * 5 + [(85, 65)] * 2)

    def test_items_handed_straight_to_the_draft(self):
        items = [{'title': None}, {}, {'title': ' \n '},
                 {'title': 'Real thing', 'venue': None, 'description': None, 'score': 100}]
        text = draft(events=items, reddit=items, local=items)
        self.assertIn('Real thing', text)
        self.assertNotIn('None', text)
        self.assertNotIn('****', text)


if __name__ == '__main__':
    unittest.main()
