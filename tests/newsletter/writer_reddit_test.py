"""The writer must hand over the real characters of a Reddit post.

Reddit's listing JSON writes &, < and > as &amp;, &lt; and &gt;. The email now
escapes all issue text, so an entity left in the draft would be shown to readers
as "&amp;". From the repo root:

    python tests/newsletter/writer_reddit_test.py

Runs the writer's real fetch_reddit() and generate_newsletter() on a made-up
listing. Nothing touches the network and no package needs to be installed.
"""
import contextlib
import importlib.util
import io
import os
import random
import sys
import tempfile
import types
import unittest
from pathlib import Path

sys.dont_write_bytecode = True  # leave no __pycache__ in the repo

# Stand-ins for the two packages the writer imports at the top.
requests = types.ModuleType('requests')
requests.get = None
dotenv = types.ModuleType('dotenv')
dotenv.load_dotenv = lambda *args, **kwargs: None
sys.modules['requests'] = requests
sys.modules['dotenv'] = dotenv

OUTPUT = tempfile.TemporaryDirectory()
os.environ['NEWSLETTER_OUTPUT_DIR'] = OUTPUT.name

SOURCE = Path(__file__).resolve().parents[2] / 'automation' / 'generate_newsletter.py'
spec = importlib.util.spec_from_file_location('generate_newsletter', SOURCE)
writer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(writer)

# As Reddit sends it. The last post's title really does contain "&amp;" as
# typed by its author, which arrives escaped a second time.
POSTS = [
    {'title': 'Best food &amp; drink spots in Seminole Heights', 'score': 500, 'num_comments': 90,
     'selftext': '&gt; quoted: my wings &amp; beer list &lt;3'},
    {'title': 'Sunset kayaking &amp; paddle boards at Davis Islands', 'score': 200, 'num_comments': 30,
     'selftext': 'Bring water &amp; snacks.'},
    {'title': 'How do I type &amp;amp; in a title', 'score': 100, 'num_comments': 10, 'selftext': ''},
]


class Reply:
    status_code = 200

    def json(self):
        return {'data': {'children': [{'data': post} for post in POSTS]}}


class RedditText(unittest.TestCase):
    def setUp(self):
        writer.requests.get = lambda url, **kwargs: Reply()
        random.seed(1)
        # The writer logs emoji, which a Windows console may not be able to print.
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def test_titles_and_text_are_decoded_once(self):
        posts = writer.fetch_reddit('tampa')
        self.assertEqual([p['title'] for p in posts], [
            'Best food & drink spots in Seminole Heights',
            'Sunset kayaking & paddle boards at Davis Islands',
            'How do I type &amp; in a title',
        ])
        self.assertEqual(posts[0]['description'], '> quoted: my wings & beer list <3')

    def test_the_draft_holds_real_characters(self):
        weather = [{'day': d, 'emoji': '☀️', 'high': 78, 'low': 60, 'desc': 'Sunny'}
                   for d in ['Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu']]
        events = [{'title': f'Show number {i}', 'venue': 'Straz Center'} for i in range(5)]
        path = writer.generate_newsletter(events, writer.fetch_reddit('tampa')[:2], [], weather)
        draft = path.read_text(encoding='utf-8')
        self.assertIn('Best food & drink spots in Seminole Heights', draft)
        self.assertNotIn('&amp;', draft)
        self.assertNotIn('&gt;', draft)
        self.assertNotIn('&lt;', draft)


if __name__ == '__main__':
    unittest.main()
