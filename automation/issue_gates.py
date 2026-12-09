"""Quality gate for a finished issue. Nothing is posted to the website unless this passes.

Three layers, all standard library:
  1. issue_contract.lint()  what the website does with the markdown (sections dropped, rows lost, bad
                            header, mock marker ...). Faithful copy of the site's parser rules.
  2. the ten substance gates from the style guide (words, named places, addresses, "free", logistics ...),
     each set near the 25th percentile of the owner's hand-written issues. A thin template issue fails
     almost all of them (it passed 0.7 of 10); the five best hand-written issues pass 10 of 10.
  3. calendar and house rules: weekday and date must agree, no event before the issue week, no
     template boilerplate, no politics or crime, no placeholder weather, and a GROUNDING check that every
     street address and price in the issue appears in the research notes or the data it was written from.

check_issue() returns a Report. report.errors must be empty to ship. report.warnings are logged only.
"""

import json
import re
from datetime import date

import issue_contract as ic
from issue_calendar import MONTHS, WEEKDAYS
from topic_filter import political_terms

MIN_GATES = 8             # of 10, per the style guide ("a draft that passes fewer than 8 should be rewritten")
MIN_WORDS = 1500
MIN_CHARS = 9500

# ── regexes (definitions from the style analysis, so a number here means the same as in the guide) ──
TIMES = re.compile(r"\b\d{1,2}(?::\d{2})?(?:\s?(?:-|–|to)\s?\d{1,2}(?::\d{2})?)?\s?(?:[AaPp]\.?[Mm]\.?)(?![A-Za-z])")
NOON = re.compile(r"\bnoon\b", re.I)
PRICE = re.compile(r"\$\s?\d[\d,]*(?:\.\d{1,2})?(?:[KkMm]\b)?")
FREE = re.compile(r"\bfree\b", re.I)
STREET = re.compile(r"\b\d{2,5}\s+(?:[NSEW]\.?\s+)?(?:[A-Z0-9][\w.'’&-]*\s+){0,3}(?:St|Street|Ave|Avenue|Blvd|Boulevard|Dr|Drive|Rd|Road|Ln|Lane|Way|Pkwy|Parkway|Ct|Court|Pl|Place|Hwy|Highway|Cir|Trail|Ter|Terrace|Sq|Square|Bayway)\b")
IMPERATIVES = set("""Go Get Book Reserve Make Grab Bring Park Check Pull Follow Buy Arrive Show Try Walk Stop Plan Leave Take Skip Order Call Start Come Visit Pick Find Use Hit Head Wear Pack Stay Drink Watch Eat Sit Tell Wave Remember Support Don't Do Be Look Expect Rideshare Catch Keep Save Build Stand Spend Pay Reapply Hydrate Sign Click Subscribe Share Pair Lock Put Let Ride Listen Stick Sample Taste Split Enjoy Explore Fix Bookmark Stack""".split())
BOOKING = re.compile(r"\b(?:book|booking|reserv\w+|tickets?|sell(?:s)? out|sold out|RSVP|early bird)\b", re.I)
LOGISTICS = re.compile(r"\b(?:before \d|after \d|before noon|before the (?:crowd|line|heat|storm)|weeknight|weekday|early|parking|park (?:at|in|on|once)|rideshare|trolley|streetcar|garage|arrive|get there|line\b|sells? out|sold out|bring (?:cash|a |binoculars|water|sunscreen|food|everything|your)|reserv\w+|book (?:ahead|early|now|a)|walk[- ]?in|cash|doors|gates)\b", re.I)
VENUE = re.compile(r"(?:[A-Z0-9][\w'’&.-]*\s+){1,4}(?:Park|Preserve|Beach|Pier|Museum|Theatre|Theater|Center|Centre|Stadium|Arena|Field|Market|Bakery|Restaurant|Cafe|Café|Bar|Grill|Kitchen|Brewing|Brewery|Island|Key|Gardens|Garden|Hall|Works|Wharf|Bridge|Docks|Trail|Lounge|Tavern|Taproom|Club|District|Village|Plaza|Springs|Aquarium|Amphitheatre|Amphitheater|Riverwalk|Fairgrounds|Collective|Roasters|Pub|House|Tequilaria|Causeway|Skyway|Zoo|Library|Campus|Hotel|Resort|Station|Square|Gallery|Studios?)\b")
URL_RE = re.compile(r"https?://\S+")
IMG_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]*\)")
TOKEN_RE = re.compile(r"[A-Za-z0-9$@][A-Za-z0-9'’$%@./:+&-]*")
ALNUM = re.compile(r"[A-Za-z0-9]")
WEEKDAY_NAMES = r"(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)"
MONTH_NAMES = r"(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)"
_WD_PREFIX = {'mon': 0, 'tue': 1, 'wed': 2, 'thu': 3, 'fri': 4, 'sat': 5, 'sun': 6}
_MONTH_PREFIX = {m[:3].lower(): i + 1 for i, m in enumerate(MONTHS)}
# "Friday December 11", "Fri, Dec. 11", "Thursday the 10th" is not matched on purpose (no month).
WEEKDAY_DATE = re.compile(r"\b(" + WEEKDAY_NAMES + r")\b\.?,?\s+(" + MONTH_NAMES + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b")
WEEKDAY_SLASH = re.compile(r"\b(" + WEEKDAY_NAMES + r")\b\.?,?\s+(\d{1,2})/(\d{1,2})\b")
PHONE = re.compile(r"(?<!\d)\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?!\d)")
RANGE_BEFORE = re.compile(r"(?:\b(?:through|thru|to|until|and)\s+|[&/]\s*)$", re.I)
RANGE_AFTER = re.compile(r"\s*(?:to|through|thru|-)\s*(?:\d|" + MONTH_NAMES + r")", re.I)
MONTH_DAY = re.compile(r"\b(" + MONTH_NAMES + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b")
BAD_ORDINAL = re.compile(r"\b(?:0\d(?:st|nd|rd|th)|\d*[1-3]th(?<!11th)(?<!12th)(?<!13th)|1[1-3](?:st|nd|rd))\b")
LONGRUN_WORDS = re.compile(r"\b(?:through|thru|until|till|ongoing|now open|every|nightly|daily|weekly|runs?|continues?|closes?|closing|last chance|since|opened|opens?|re-?opens?|returns?|extended|on sale|went|announced|closed)\b", re.I)

# Sentences and phrases that belong to the old template, never to a hand-written issue.
FORBIDDEN_STRINGS = [
    "Classic Tampa week", "Here's the breakdown", "Get there early and grab your spot",
    "all happening in the next 7 days", "Everything But The Paywall",
    "Stop reading, start going", "I'll be back Thursday with more", "Forecast unavailable",
]
# Old banner lines. Matched case by case so an ordinary sentence ("free events in Tampa Bay", "then go explore.") is fine.
FORBIDDEN_CASE_SENSITIVE = [re.compile(r"(?m)^\s*EVENTS IN TAMPA BAY\s*$"), re.compile(r"(?m)^\s*Tampa Bay News\s*$"),
                            re.compile(r"(?m)^Go explore\.")]
# The website reads a paragraph that names one of its sections as that section (and drops the real one).
SECTION_NAMES_IN_CLOSING = re.compile(r"hidden gems?|event roundup|happenin|at a glance|weather whisper|community pick|"
                                      r"in today.s pulse|new in town|upcoming features|local business|digest", re.I)
# Owner phrases the template turned into fixed text: fine once, a sign of template voice when repeated.
RATIONED = ["Trust me on this one", "Worth your time", "This week is stacked", "Let me walk you through it",
            "Pick your lane and go", "Actually go do something", "Tampa doesn't slow down", "You know the move"]

PLACEHOLDER_WEATHER = ["Sunny, breezy", "Morning fog, then sunny", "20% chance PM showers"]   # the old template's fixed table cells


class Report:
    def __init__(self):
        self.errors = []      # block the post
        self.warnings = []    # logged only
        self.metrics = {}
        self.gates = {}

    def err(self, rule, msg):
        self.errors.append((rule, msg))

    def warn(self, rule, msg):
        self.warnings.append((rule, msg))

    @property
    def ok(self):
        return not self.errors

    def lines(self, errors_only=False):
        out = [f'ERROR {r}: {m}' for r, m in self.errors]
        if not errors_only:
            out += [f'warn  {r}: {m}' for r, m in self.warnings]
        return out


# ── text helpers ─────────────────────────────────────────────────────

def strip_md(text):
    t = IMG_RE.sub(' ', text)
    t = LINK_RE.sub(r'\1', t)
    return URL_RE.sub(' ', t)


def count_words(text):
    return sum(1 for t in strip_md(text).split() if ALNUM.search(t))


def sentences(text):
    t = strip_md(text)
    t = re.sub(r'[*_>`|#]', ' ', t)
    t = re.sub(r'\s+', ' ', t)
    parts = re.split(r'(?<=[.!?])\s+(?=[A-Z"\'(“0-9])', t)
    return [p.strip() for p in parts if TOKEN_RE.findall(p)]


def shingle_repeat(text, n=8):
    toks = [t.lower() for t in TOKEN_RE.findall(strip_md(text))]
    if len(toks) < n:
        return 0.0
    counts = {}
    for i in range(len(toks) - n + 1):
        k = tuple(toks[i:i + n])
        counts[k] = counts.get(k, 0) + 1
    rep = sum(v for v in counts.values() if v > 1)
    return 100.0 * rep / sum(counts.values())


def body_text(secs):
    """Everything except header, footer, pictures and banner, with weather table rows removed."""
    parts = []
    for s in secs:
        if s.label in ('header', 'footer', 'image', 'banner'):
            continue
        txt = s.text
        if s.label == 'weather':
            txt = '\n'.join(l for l in txt.split('\n') if not l.startswith('|'))
        parts.append(txt)
    return '\n\n'.join(parts)


def _norm(s):
    return re.sub(r'[^a-z0-9$]+', ' ', (s or '').lower()).strip()


# ── the ten gates ────────────────────────────────────────────────────

def substance_metrics(raw, secs):
    body = body_text(secs)
    sents = sentences(body)
    venues = {re.sub(r'\s+', ' ', m.group(0)).strip().lower() for m in VENUE.finditer(strip_md(body))}
    imgs = [s for s in secs if s.label == 'image' and s.data.get('image')]
    sl = [len(TOKEN_RE.findall(s)) for s in sents]
    return {
        'words': count_words(raw),
        'chars': len(raw),
        'named_venues': len(venues),
        'clock_times': len(TIMES.findall(body)) + len(NOON.findall(body)),
        'free_mentions': len(FREE.findall(body)),
        'street_addresses': len(STREET.findall(body)),
        'logistics_sentences': sum(1 for s in sents if LOGISTICS.search(s)),
        'cta_sentences': sum(1 for s in sents if s.split() and s.split()[0].strip('*"\'(') in IMPERATIVES),
        'booking_words': len(BOOKING.findall(body)),
        'repeat_8gram_pct': round(shingle_repeat(body), 2),
        'images': len(imgs),
        'avg_sentence_words': round(sum(sl) / len(sl), 1) if sl else 0,
        'pct_sentences_le5': round(100 * sum(1 for x in sl if x <= 5) / len(sl), 1) if sl else 0,
        'exclamations': body.count('!'),
    }


GATES = [  # (metric, op, threshold)
    ('words', '>=', MIN_WORDS), ('named_venues', '>=', 14), ('clock_times', '>=', 12), ('free_mentions', '>=', 4),
    ('street_addresses', '>=', 3), ('logistics_sentences', '>=', 9), ('cta_sentences', '>=', 9),
    ('booking_words', '>=', 4), ('repeat_8gram_pct', '<=', 3.0), ('images', '>=', 2),
]


def evaluate_gates(m):
    res = {}
    for key, op, thr in GATES:
        v = m[key]
        res[key] = (v >= thr) if op == '>=' else (v <= thr)
    return res


# ── calendar checks ──────────────────────────────────────────────────

def _resolve(month, day, start, end):
    """The date a 'Month D' means inside an issue week that may cross a year end."""
    for year in (start.year, end.year, start.year - 1, end.year + 1):
        try:
            d = date(year, month, day)
        except ValueError:
            continue
        if abs((d - start).days) <= 200:
            return d
    return None


def calendar_findings(texts, plan, rep):
    """texts: list of (field, text). Weekday and date must agree; list dates must not precede the week."""
    start, end = plan['start'], plan['end']
    for field, text in texts:
        for m in WEEKDAY_DATE.finditer(text):
            # "Friday through Sunday, July 24 to 26": the date belongs to the FIRST weekday of a range, so skip
            # a weekday that closes a range ("through Sunday, July 24") or a date that opens one ("July 24 to 26").
            before = text[max(0, m.start() - 14):m.start()]
            after = text[m.end():m.end() + 12]
            if RANGE_BEFORE.search(before) or RANGE_AFTER.match(after):
                continue
            wd = _WD_PREFIX[m.group(1)[:3].lower()]
            d = _resolve(_MONTH_PREFIX[m.group(2)[:3].lower()], int(m.group(3)), start, end)
            if d and d.weekday() != wd:
                rep.err('DATE', f'{field}: "{m.group(0)}" but {d.isoformat()} is a {WEEKDAYS[d.weekday()]}')
        for m in WEEKDAY_SLASH.finditer(text):
            wd = _WD_PREFIX[m.group(1)[:3].lower()]
            d = _resolve(int(m.group(2)), int(m.group(3)), start, end)
            if d and d.weekday() != wd:
                rep.err('DATE', f'{field}: "{m.group(0)}" but {d.isoformat()} is a {WEEKDAYS[d.weekday()]}')


def past_event_findings(by, plan, rep):
    """In the lists that promise something to do, a lone date before the week is a past event."""
    start = plan['start']
    for lab in ('glance', 'roundup', 'proTips', 'gems'):
        if lab not in by:
            continue
        for text, _ln in by[lab].data['items']:
            if LONGRUN_WORDS.search(text):
                continue
            for m in MONTH_DAY.finditer(text):
                d = _resolve(_MONTH_PREFIX[m.group(1)[:3].lower()], int(m.group(2)), start, plan['end'])
                if d and d < start:
                    rep.err('PAST', f'{lab}: "{text[:60]}..." is dated {d.isoformat()}, before the week starts {start.isoformat()}')
                    break


# ── grounding ────────────────────────────────────────────────────────

def grounding_findings(body, source_text, rep, max_prices=2):
    """Every street address and price must appear in the notes or data the issue was written from."""
    src = _norm(source_text)
    src_nums = set(re.findall(r'\d[\d,]*(?:\.\d+)?', source_text))
    bad_addr, bad_price = [], []
    plain = strip_md(body)
    for m in STREET.finditer(plain):
        if re.search(MONTH_NAMES + r"\.?\s*$", plain[max(0, m.start() - 12):m.start()]):    # "December 12 St. Pete"
            continue
        a = _norm(m.group(0))
        if a and a not in src:
            # tolerate "Street" vs "St" and "North" vs "N" by requiring the number and the first street word
            toks = a.split()
            key = ' '.join(toks[:2]) if len(toks) >= 2 else a
            if key not in src:
                bad_addr.append(m.group(0))
    for m in PRICE.finditer(strip_md(body)):
        n = re.sub(r'[^\d.,]', '', m.group(0)).rstrip('.,')
        n_plain = n.replace(',', '')
        if n not in src_nums and n_plain not in {x.replace(',', '') for x in src_nums}:
            bad_price.append(m.group(0))
    src_phones = {re.sub(r'\D', '', p.group(0)) for p in PHONE.finditer(source_text)}
    bad_phone = [m.group(0) for m in PHONE.finditer(strip_md(body)) if re.sub(r'\D', '', m.group(0)) not in src_phones]
    for ph in bad_phone:
        rep.err('GROUND', f'phone number not found in the research or data: "{ph}"')
    for a in bad_addr:
        rep.err('GROUND', f'street address not found in the research or data: "{a}"')
    if len(bad_price) > max_prices:
        rep.err('GROUND', f'{len(bad_price)} prices not found in the research or data, for example {bad_price[:4]}')
    elif bad_price:
        rep.warn('GROUND', f'price not found in the research or data: {bad_price}')


# ── the whole check ──────────────────────────────────────────────────

def check_issue(markdown, plan, source_text='', today=None, weather_rows=None, allowed_images=None):
    """Run every check. `plan` comes from issue_calendar.plan_issue; `source_text` is the research notes and
    data bundle (as text) the issue was written from; `weather_rows` are the real forecast rows."""
    rep = Report()
    raw = markdown
    findings, metrics, by, secs = ic.lint(raw, path=None, issue_date=plan['issue_date'], substance=False,
                                          today=today or date.fromisoformat(plan['today']))
    rep.metrics = dict(metrics)

    # 1. the website's rules
    skip = {'W11', 'W28'}      # the guide's own gates below replace the contract's substance floors
    for f in findings:
        if f.rule in skip:
            continue
        if f.sev in ('FATAL', 'LOSS', 'WARN'):
            rep.err(f.rule, f'line {f.line}: {f.msg}' if f.line else f.msg)

    # 2. the ten gates
    sm = substance_metrics(raw, secs)
    rep.metrics.update(sm)
    rep.gates = evaluate_gates(sm)
    passed = sum(rep.gates.values())
    rep.metrics['gates_passed'] = passed
    if passed < MIN_GATES:
        failed = [k for k, ok in rep.gates.items() if not ok]
        rep.err('GATES', f'passes {passed} of 10 substance gates (needs {MIN_GATES}); failing: ' +
                ', '.join(f'{k}={sm[k]}' for k in failed))
    if sm['words'] < MIN_WORDS or sm['chars'] < MIN_CHARS:
        rep.err('LENGTH', f'{sm["words"]} words / {sm["chars"]} characters; a full issue has at least {MIN_WORDS} words and {MIN_CHARS} characters')
    if sm['words'] > 3200:
        rep.warn('LENGTH', f'{sm["words"]} words is longer than the owner\'s longest issues (about 2,700)')
    if sm['exclamations'] > 1:
        rep.warn('VOICE', f'{sm["exclamations"]} exclamation marks (the owner uses at most one)')
    if sm['pct_sentences_le5'] > 22:
        rep.warn('VOICE', f'{sm["pct_sentences_le5"]}% of sentences have 5 words or fewer (the owner stays under about 20%)')

    # 3. required parts the contract only warns about
    for lab, nm, lo in (('glance', 'This Week at a Glance', 7), ('proTips', "Marv's Tampa Pro Tips", 5),
                        ('digest', 'Digest', 6), ('gems', 'Hidden Gems', 5), ('roundup', 'Event Roundup', 6)):
        n = len(by[lab].data['items']) if lab in by else 0
        if n < lo:
            rep.err('SECTION', f'{nm} has {n} items; it needs at least {lo}')
    if 'teaser' not in by or len(by['teaser'].data['items']) < 3:
        rep.err('SECTION', "In Today's Pulse needs 3 to 5 bullets")
    if 'proTip' not in by:
        rep.err('SECTION', 'missing the Pro Tip')
    wx_rows = ic.parse_weather(by['weather'])['rows'] if 'weather' in by else []
    if len(wx_rows) != 7:
        rep.err('WEATHER', f'the weather table has {len(wx_rows)} rows; it needs exactly 7')
    if weather_rows:
        for want in weather_rows:
            if not (isinstance(want.get('high'), int) and isinstance(want.get('low'), int)):
                rep.err('WEATHER', f"the forecast for {want.get('day')} is missing a number; a real forecast is required for every day")
        for row, want in zip(wx_rows, weather_rows):
            if want.get('high') != '--' and f"{want['high']}°/{want['low']}°" not in row['hiLo'].replace(' ', ''):
                rep.err('WEATHER', f'row {row["day"]}: "{row["hiLo"]}" is not the forecast {want["high"]}/{want["low"]}')
    for ln in raw.split('\n'):
        cells = [c.strip().lower() for c in ln.strip().strip('|').split('|')] if ln.startswith('|') else []
        if cells and cells[-1] in {s.lower() for s in PLACEHOLDER_WEATHER}:
            rep.err('WEATHER', 'a weather table row carries the old template conditions; every row must come from the forecast')

    # 4. dates
    texts = []
    for lab in ('glance', 'teaser', 'digest', 'gems', 'proTips', 'roundup', 'water'):
        if lab in by:
            texts += [(lab, t) for t, _ in by[lab].data['items']]
    for lab in ('weather', 'closing'):
        if lab in by:
            texts.append((lab, by[lab].text))
    for lab in ('greeting', 'proTip'):
        if lab in by or lab == 'greeting':
            sec = next((s for s in secs if s.label == lab), None)
            if sec:
                texts.append((lab, sec.data.get('text', sec.text)))
    if 'pick' in by:
        texts.append(('pick', by['pick'].text))
    calendar_findings(texts, plan, rep)
    past_event_findings(by, plan, rep)
    if BAD_ORDINAL.search(raw):
        rep.err('DATE', f'bad ordinal in the text: "{BAD_ORDINAL.search(raw).group(0)}"')
    if plan['range_text'] not in raw:
        rep.err('DATE', f'the header date range must read exactly "{plan["range_text"]}"')

    # 5. house rules
    for s in FORBIDDEN_STRINGS:
        if s.lower() in raw.lower():
            rep.err('BOILERPLATE', f'template phrase "{s}" must not appear')
    for rx in FORBIDDEN_CASE_SENSITIVE:
        if rx.search(raw):
            rep.err('BOILERPLATE', f'template line "{rx.search(raw).group(0).strip()}" must not appear')
    lead_in = raw.split('See you next Thursday.')[0].rsplit('\n---\n', 1)[-1] if 'See you next Thursday.' in raw else ''
    if SECTION_NAMES_IN_CLOSING.search(lead_in):
        rep.err('CLOSING', f'the closing paragraph names a section ("{SECTION_NAMES_IN_CLOSING.search(lead_in).group(0)}"); '
                'the website would read it as that section and drop the real one. Reword the closing without section names')
    if allowed_images is not None:
        urls = re.findall(r"!\[[^\]]*\]\(([^)\s]*)\)", raw)
        for u in urls:
            if u not in allowed_images:
                rep.err('IMAGE', 'a picture address is not one of the supplied images')
        if len(set(urls)) != len(urls):
            rep.err('IMAGE', 'the same picture is used more than once')
    for s in RATIONED:
        if len(re.findall(re.escape(s), raw, re.I)) > 1:
            rep.err('BOILERPLATE', f'"{s}" is used more than once; it reads as template voice')
    if not re.search(r'See you next Thursday\.', raw):
        rep.err('CLOSING', 'the closing needs the line "See you next Thursday."')
    if 'Marv' not in raw.split('See you next Thursday.')[-1][:40]:
        rep.err('CLOSING', 'the sign-off "Marv 🚀" must follow "See you next Thursday."')
    visible = body_text(secs)
    terms = political_terms(visible)
    if terms:
        rep.err('TOPIC', f'politics or crime terms found: {terms}; the newsletter never covers them')
    if re.search(r'[–—]', raw):
        rep.err('STYLE', 'no em or en dashes; write ranges with "to"')
    contractions = len(re.findall(r"\b\w+n['’]t\b|\b(?:it|that|what|here|let|there|you|we|they|i)['’](?:s|re|ve|ll|d|m)\b", visible, re.I))
    per_k = 1000.0 * contractions / max(1, count_words(visible))
    rep.metrics['contractions_per_1k'] = round(per_k, 1)
    if per_k > 12:
        rep.warn('VOICE', f'{per_k:.0f} contractions per 1,000 words (the editorial voice uses about 1 to 10)')

    # 6. grounding: the facts a reader can act on must come from the research
    if source_text:
        grounding_findings(visible, source_text, rep)
    return rep
