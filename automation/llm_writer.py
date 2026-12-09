"""Research and write the weekly issue with Claude.

Two model calls, then a program checks the result before anything is posted:

  1. RESEARCH  Claude, with web search and page fetch, turns the data bundle into a verified fact sheet
               (addresses, times, prices, parking, hidden gems, local stories). The bundle is leads, not copy.
  2. WRITE     Claude writes the issue from the fact sheet only (no web access), guided by the style rules and
               three real past issues, then code fixes the header and weather table to the true values.

issue_gates.check_issue() then refuses a thin or wrong draft; up to two repair passes send Claude the exact
problems. If it still fails, WriterError is raised and nothing is posted (the workflow fails loudly).

The Actions log is public: this module logs counts and rule names, never the fact sheet, the draft or the key.
"""

import json
import os
import re
import time
from datetime import date
from pathlib import Path

import requests

import issue_gates
import nl_sources
from topic_filter import clean, is_political

STYLE_DIR = Path(__file__).resolve().parent / 'writer_style'
MODEL = os.environ.get('NEWSLETTER_MODEL') or 'claude-opus-5-5'                      # writes the issue
RESEARCH_MODEL = os.environ.get('NEWSLETTER_RESEARCH_MODEL') or 'claude-sonnet-5-5'   # does the searching and reading
MAX_CONTINUATIONS = 10       # a paused server-tool turn is sent back this many times at most
STREAM_TRIES = 3             # one request is tried this many times when the API is briefly overloaded or the connection drops
MAX_REPAIRS = 2
RESEARCH_MAX_TOKENS = 48000
WRITE_MAX_TOKENS = 48000
WEB_SEARCH_USES = int(os.environ.get('NEWSLETTER_MAX_SEARCHES') or 30)
WEB_FETCH_USES = int(os.environ.get('NEWSLETTER_MAX_FETCHES') or 16)

# Floors for the fact sheet: below these the writer would have to pad, so we ask for more research once.
MIN_EVENTS, MIN_GEMS, MIN_STORIES, MIN_OPENINGS = 12, 5, 5, 2


class WriterError(Exception):
    """The issue could not be produced to standard. Nothing is posted."""


def log(msg):
    print(msg, flush=True)


def safe_line(line, quote_chars=24):
    """A problem line for the PUBLIC log: any quoted piece of the unapproved draft is cut to a few words."""
    return re.sub(r'"([^"]{%d})[^"]*"' % quote_chars, r'"\1..."', line)[:220]


# ── style files ──────────────────────────────────────────────────────

def _read(name):
    return (STYLE_DIR / name).read_text(encoding='utf-8-sig')


def load_style():
    exemplars = []
    for name, label in (('exemplar_winter_issue3.md', 'winter issue (voice and seasonal framing; its items are shorter than the target)'),
                        ('exemplar_summer_issue26.md', 'early summer issue (the depth benchmark)'),
                        ('exemplar_latesummer_issue30.md', 'late summer issue (the newest format)')):
        exemplars.append((label, _read(name).strip()))
    system = _read('writer_prompt.md').strip() + '\n\n# EXEMPLARS\n\nThree real past issues. They show voice, depth and format. ' \
        'Their facts are old: never reuse their events, places, people or sentences.\n'
    for i, (label, text) in enumerate(exemplars, 1):
        system += f'\n<exemplar number="{i}" description="{label}">\n{text}\n</exemplar>\n'
    return {
        'writer_system': system,
        'research_system': _read('research_prompt.md').strip(),
        'images': json.loads(_read('images.json')),
        'past_names': json.loads(_read('past_names.json')),
    }


def live_images(pool):
    """Drop pictures whose address no longer answers; a dead picture leaves an empty slot on the page."""
    ok = []
    for im in pool:
        try:
            r = requests.head(im['url'], timeout=10, allow_redirects=True, headers={'User-Agent': 'TampaPulseNewsletter/1.0'})
            if r.status_code == 200:
                ok.append(im)
        except requests.RequestException:
            continue
    return ok


# ── Anthropic calls ──────────────────────────────────────────────────

def _client():
    if not os.environ.get('ANTHROPIC_API_KEY'):
        raise WriterError('ANTHROPIC_API_KEY is not set. Add it as a GitHub Actions secret named ANTHROPIC_API_KEY.')
    import anthropic
    return anthropic.Anthropic(max_retries=3)


class Usage:
    def __init__(self):
        self.input = self.output = self.cache_read = self.cache_write = self.searches = self.fetches = self.calls = 0

    def add(self, msg):
        u = getattr(msg, 'usage', None)
        self.calls += 1
        if not u:
            return
        self.input += getattr(u, 'input_tokens', 0) or 0
        self.output += getattr(u, 'output_tokens', 0) or 0
        self.cache_read += getattr(u, 'cache_read_input_tokens', 0) or 0
        self.cache_write += getattr(u, 'cache_creation_input_tokens', 0) or 0
        st = getattr(u, 'server_tool_use', None)
        if st:
            self.searches += getattr(st, 'web_search_requests', 0) or 0
            self.fetches += getattr(st, 'web_fetch_requests', 0) or 0

    def line(self):
        return (f'{self.calls} calls, {self.input:,} input tokens (+{self.cache_read:,} cached), '
                f'{self.output:,} output tokens, {self.searches} searches, {self.fetches} page fetches')


_sleep = time.sleep           # tests replace this


def _transient(e):
    """Overloaded, rate limited, a server error or a dropped connection: worth asking again. Anything else is not."""
    import anthropic
    if isinstance(e, anthropic.APIConnectionError):          # includes timeouts
        return True
    code = getattr(e, 'status_code', None)
    if isinstance(e, anthropic.APIStatusError):
        return code in (408, 409, 429, 500, 502, 503, 504, 529) or code is None
    return False


def _stream(client, params):
    """One streaming request, returned whole. Streaming keeps long requests from timing out.

    The SDK retries a request that fails before it starts. An error that arrives in the middle of the stream
    is not retried by the SDK, so it is retried here (the same request again; nothing is lost)."""
    last = None
    for attempt in range(STREAM_TRIES):
        try:
            with client.messages.stream(**params) as s:
                return s.get_final_message()
        except Exception as e:
            if not _transient(e):
                raise
            last = e
            log(f'  the API had a hiccup ({type(e).__name__}); trying again ({attempt + 1} of {STREAM_TRIES - 1})')
            if attempt + 1 < STREAM_TRIES:
                _sleep(20 * (attempt + 1))
    raise last


def _text_of(msg):
    return ''.join(b.text for b in msg.content if getattr(b, 'type', '') == 'text' and getattr(b, 'text', None))


def _check_stop(msg, what):
    sr = getattr(msg, 'stop_reason', None)
    if sr == 'refusal':
        raise WriterError(f'{what}: the model declined the request (stop_reason=refusal)')
    if sr == 'max_tokens':
        raise WriterError(f'{what}: the reply hit the length limit before it finished')
    if sr not in ('end_turn', 'stop_sequence', None):
        raise WriterError(f'{what}: the reply stopped early (stop_reason={sr})')


# ── research ─────────────────────────────────────────────────────────

def extract_json(text):
    """The JSON object in a reply, tolerating a code fence or a line of chatter around it."""
    t = text.strip()
    t = re.sub(r'^```(?:json)?\s*|\s*```$', '', t)
    a, b = t.find('{'), t.rfind('}')
    if a < 0 or b <= a:
        raise ValueError('no JSON object found')
    return json.loads(t[a:b + 1])


def _research_user(plan, bundle, avoid):
    issue = {k: v for k, v in plan.items() if k not in ('start', 'end')}
    return (
        'ISSUE PLAN (the weekday table is authoritative):\n' + json.dumps(issue, ensure_ascii=False) + '\n\n'
        'AVOID: hidden gems and spotlights used in recent issues; pick different places:\n'
        + json.dumps(avoid['gems'][-80:], ensure_ascii=False) + '\n\n'
        'DATA BUNDLE (leads from free sources; confirm and extend them):\n' + json.dumps(nl_sources.compact(bundle), ensure_ascii=False)
    )


def _tools():
    return [
        {'type': 'web_search_20260209', 'name': 'web_search', 'max_uses': WEB_SEARCH_USES,
         'user_location': {'type': 'approximate', 'city': 'Tampa', 'region': 'Florida', 'country': 'US',
                           'timezone': 'America/New_York'}},
        {'type': 'web_fetch_20260209', 'name': 'web_fetch', 'max_uses': WEB_FETCH_USES, 'max_content_tokens': 15000},
    ]


def _run_research_turn(client, system, messages, usage):
    """One research turn, resumed while the server pauses a long tool run."""
    msg = None
    for i in range(MAX_CONTINUATIONS + 1):
        msg = _stream(client, dict(model=RESEARCH_MODEL, max_tokens=RESEARCH_MAX_TOKENS, system=system, tools=_tools(),
                                   messages=messages, output_config={'effort': 'medium'}))
        usage.add(msg)
        if getattr(msg, 'stop_reason', None) != 'pause_turn':
            break
        log(f'  research paused by the server; continuing ({i + 1})')
        messages = messages + [{'role': 'assistant', 'content': msg.content}]
    _check_stop(msg, 'research')
    return msg


def clean_sheet(sheet, plan):
    """Keep only what the writer may use: dated inside the week, no politics, one-line text, http(s) sources."""
    start, end = plan['start'], plan['end']

    def one_line(x):
        if isinstance(x, str):
            return clean(x)
        if isinstance(x, list):
            return [one_line(i) for i in x]
        if isinstance(x, dict):
            return {k: one_line(v) for k, v in x.items()}
        return x

    sheet = one_line(sheet if isinstance(sheet, dict) else {})
    seen, events = set(), []
    for e in (sheet.get('events') if isinstance(sheet.get('events'), list) else []):
        if not isinstance(e, dict) or not isinstance(e.get('name'), str) or not e['name']:
            continue
        try:
            d = date.fromisoformat(str(e.get('date') or '')[:10])
            ed = date.fromisoformat(str(e.get('end_date') or e.get('date'))[:10])
        except ValueError:
            continue
        if ed < start or d > end or is_political(e['name']):
            continue
        key = (e['name'].lower(), d.isoformat())
        if key in seen:
            continue
        seen.add(key)
        e['sources'] = [u for u in (e.get('sources') if isinstance(e.get('sources'), list) else []) if isinstance(u, str) and u.startswith('https://')][:3]
        events.append(e)
    sheet['events'] = sorted(events, key=lambda e: (str(e.get('date') or ''), str(e.get('start_time') or '')))
    for key, name_field in (('openings_closings', 'name'), ('local_stories', 'claim'), ('hidden_gems', 'name'), ('sports', 'team')):
        items = sheet.get(key) if isinstance(sheet.get(key), list) else []
        sheet[key] = [i for i in items if isinstance(i, dict) and isinstance(i.get(name_field), str) and i.get(name_field)
                      and not is_political(json.dumps({k: v for k, v in i.items() if k != 'sources'}, ensure_ascii=False))]
    return sheet


def sheet_shortfalls(sheet):
    out = []
    for key, floor in (('events', MIN_EVENTS), ('hidden_gems', MIN_GEMS), ('local_stories', MIN_STORIES), ('openings_closings', MIN_OPENINGS)):
        n = len(sheet.get(key) or [])
        if n < floor:
            out.append(f'{key}: {n} (needs at least {floor})')
    return out


def research(client, style, plan, bundle, usage):
    user = _research_user(plan, bundle, style['past_names'])
    messages = [{'role': 'user', 'content': user}]
    msg = _run_research_turn(client, style['research_system'], messages, usage)
    text = _text_of(msg)
    try:
        sheet = clean_sheet(extract_json(text), plan)
    except (ValueError, TypeError, AttributeError):
        log('  research reply was not valid JSON; asking for the JSON again')
        messages = messages + [{'role': 'assistant', 'content': text or '(empty)'},
                               {'role': 'user', 'content': 'Return the fact sheet again as ONE valid JSON object and nothing else.'}]
        msg = _run_research_turn(client, style['research_system'], messages, usage)
        text = _text_of(msg)
        try:
            sheet = clean_sheet(extract_json(text), plan)
        except (ValueError, TypeError, AttributeError):
            raise WriterError('research did not return a usable fact sheet')
    short = sheet_shortfalls(sheet)
    if short:
        log('  research is short: ' + '; '.join(short) + '. Asking for more.')
        messages = [{'role': 'user', 'content': user}, {'role': 'assistant', 'content': text},
                    {'role': 'user', 'content': 'The fact sheet is below the minimum for these lists: ' + '; '.join(short) +
                     '. Search for more verified items for those lists and return the COMPLETE fact sheet again '
                     '(everything you already had plus the new items) as ONE valid JSON object and nothing else.'}]
        msg = _run_research_turn(client, style['research_system'], messages, usage)
        try:
            sheet2 = clean_sheet(extract_json(_text_of(msg)), plan)
            if sum(len(sheet2.get(k) or []) for k in ('events', 'hidden_gems', 'local_stories', 'openings_closings')) >= \
               sum(len(sheet.get(k) or []) for k in ('events', 'hidden_gems', 'local_stories', 'openings_closings')):
                sheet = sheet2
        except (ValueError, TypeError, AttributeError):
            pass
        short = sheet_shortfalls(sheet)
    if short:
        raise WriterError('research found too little to write a full issue: ' + '; '.join(short))
    return sheet


# ── writing ──────────────────────────────────────────────────────────

def weather_table(rows):
    out = ['| Day | | High/Low | Conditions |', '|-----|---|----------|------------|']
    for r in rows:
        out.append(f"| {r['day']} | {r['emoji']} | {r['high']}°/{r['low']}° | {r['desc']} |")
    return '\n'.join(out)


def _write_user(plan, sheet, bundle, images, avoid):
    issue = {k: v for k, v in plan.items() if k not in ('start', 'end')}
    water = bundle.get('on_the_water') or {}
    has_water = bool(water.get('water_temp') or water.get('marine') or water.get('tides'))
    parts = [
        'ISSUE PLAN (the weekday table is authoritative; copy the date range exactly):\n' + json.dumps(issue, ensure_ascii=False),
        'WEATHER TABLE (real National Weather Service forecast; copy it line for line):\n' + weather_table(bundle['weather']),
        'SKY (sunrise, sunset, moon):\n' + json.dumps(bundle.get('sky') or [], ensure_ascii=False),
    ]
    if has_water:
        parts.append('ON THE WATER (real readings; the only numbers you may use for that section):\n'
                     + json.dumps({k: water[k] for k in ('water_temp', 'marine', 'tides') if water.get(k)}, ensure_ascii=False))
    else:
        parts.append('ON THE WATER: no data this week. Omit that section.')
    parts += [
        'IMAGE LIST (use three different ones, each exactly as given):\n' + json.dumps(images, ensure_ascii=False),
        'AVOID (hidden gems used in recent issues):\n' + json.dumps(avoid['gems'][-80:], ensure_ascii=False),
        'RESEARCH NOTES (verified facts and sources; the only source of addresses, prices, times and claims):\n'
        + json.dumps(sheet, ensure_ascii=False),
        'Write this week\'s issue now. Output only the markdown, starting with "# Tampa Pulse".',
    ]
    return '\n\n'.join(parts)


def _system_blocks(system):
    return [{'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}]


def tidy_markdown(text):
    """Strip anything around the issue: a code fence, a preface, a BOM, CRLF. Ends with one newline."""
    t = text.replace('\r\n', '\n').lstrip('﻿')
    i = t.find('# Tampa Pulse')
    if i > 0:
        t = t[i:]
    t = re.sub(r'\n```\s*$', '', t.rstrip())
    return t.strip() + '\n'


def finalize(md, plan, rows):
    """Put the facts the model must not change back to the truth: the header date range and the weather table."""
    lines = md.split('\n')
    for i, ln in enumerate(lines[:6]):
        if ln.startswith('### ') and i >= 1:
            lines[i] = '### ' + plan['range_text']
            break
    md = '\n'.join(lines)

    # weather: rebuild the table from the real rows; keep the model's emoji and conditions only when they are sane
    m = re.search(r'(?m)^\| Day \|.*\n(?:\|.*\n?)+', md)
    if m:
        model_rows = {}
        for ln in m.group(0).split('\n'):
            cells = [c.strip() for c in ln.strip().strip('|').split('|')]
            if len(cells) >= 4 and cells[0] in {r['day'] for r in rows}:
                model_rows[cells[0]] = cells
        out = ['| Day | | High/Low | Conditions |', '|-----|---|----------|------------|']
        for r in rows:
            cells = model_rows.get(r['day'])
            cond = r['desc']
            emoji = r['emoji']
            if cells:
                c = cells[3]
                if c and len(c) <= 90 and '|' not in c and not re.search(r'\bDay$', c) and '*' not in c:
                    cond = c
                if cells[1] and len(cells[1]) <= 8:
                    emoji = cells[1]
            out.append(f"| {r['day']} | {emoji} | {r['high']}°/{r['low']}° | {cond} |")
        md = md[:m.start()] + '\n'.join(out) + '\n' + md[m.end():]
    return md.strip() + '\n'


def write_issue(client, style, plan, sheet, bundle, images, usage, extra_messages=None):
    user = _write_user(plan, sheet, bundle, images, style['past_names'])
    messages = [{'role': 'user', 'content': user}] + (extra_messages or [])
    msg = _stream(client, dict(model=MODEL, max_tokens=WRITE_MAX_TOKENS, system=_system_blocks(style['writer_system']),
                               messages=messages, output_config={'effort': 'high'}))
    usage.add(msg)
    _check_stop(msg, 'writing')
    text = _text_of(msg)
    if '# Tampa Pulse' not in text:
        raise WriterError('the writer did not return an issue')
    return tidy_markdown(text), user


def repair_prompt(report):
    probs = '\n'.join(f'- {ln}' for ln in report.lines(errors_only=True)[:40])
    return ('The checking program rejected this issue. Fix EVERY problem below and return the complete corrected issue, '
            'in the same format, starting with "# Tampa Pulse" and nothing else. Keep everything that was already '
            'correct. Where a problem says a fact is not in the research notes, remove or replace that fact using '
            'only the notes. Where an item is thin, add facts from the notes, never invented ones.\n\nPROBLEMS:\n' + probs)


# ── the whole job ────────────────────────────────────────────────────

def source_text_for_grounding(sheet, bundle):
    """Everything the issue is allowed to take addresses and prices from."""
    return json.dumps(sheet, ensure_ascii=False) + '\n' + json.dumps(bundle, ensure_ascii=False)


def produce_issue(plan, bundle, deadline=None):
    """Returns (markdown, report, usage). Raises WriterError when no acceptable issue could be written."""
    started = time.time()
    style = load_style()
    client = _client()
    usage = Usage()
    images = live_images(style['images'])
    if len(images) < 3:
        raise WriterError(f'only {len(images)} of the pictures in the image list still load; need 3')
    log(f'writer model {MODEL}, research model {RESEARCH_MODEL}; {len(images)} pictures verified')

    log('step 1 of 2: research (web search and page fetch)')
    sheet = research(client, style, plan, bundle, usage)
    log('  fact sheet: ' + ', '.join(f"{len(sheet.get(k) or [])} {k}" for k in
                                     ('events', 'openings_closings', 'local_stories', 'hidden_gems', 'sports'))
        + ('; community pick found' if sheet.get('community_pick') else '; no community pick'))
    log(f'  so far: {usage.line()} ({int(time.time() - started)}s)')

    log('step 2 of 2: writing')
    grounding = source_text_for_grounding(sheet, bundle)
    md, user_msg = write_issue(client, style, plan, sheet, bundle, images, usage)
    md = finalize(md, plan, bundle['weather'])
    report = issue_gates.check_issue(md, plan, source_text=grounding, weather_rows=bundle['weather'],
                                     allowed_images=[im['url'] for im in images])
    log(f'  draft 1: {report.metrics["words"]} words, {report.metrics["gates_passed"]} of 10 gates, {len(report.errors)} problems')

    attempt = 0
    while not report.ok and attempt < MAX_REPAIRS:
        if deadline and time.time() > deadline:
            log('  out of time for another repair pass')
            break
        attempt += 1
        for ln in report.lines(errors_only=True)[:12]:
            log('   ' + safe_line(ln))
        extra = [{'role': 'assistant', 'content': md}, {'role': 'user', 'content': repair_prompt(report)}]
        md, _ = write_issue(client, style, plan, sheet, bundle, images, usage, extra_messages=extra)
        md = finalize(md, plan, bundle['weather'])
        report = issue_gates.check_issue(md, plan, source_text=grounding, weather_rows=bundle['weather'],
                                     allowed_images=[im['url'] for im in images])
        log(f'  draft {attempt + 1}: {report.metrics["words"]} words, {report.metrics["gates_passed"]} of 10 gates, {len(report.errors)} problems')

    log(f'done in {int(time.time() - started)}s: {usage.line()}')
    if not report.ok:
        for ln in report.lines(errors_only=True)[:25]:
            log('   ' + safe_line(ln))
        raise WriterError(f'the issue still has {len(report.errors)} problems after {attempt} repair pass(es); nothing will be posted')
    for ln in [w for w in report.lines() if w.startswith('warn')][:10]:
        log('   ' + safe_line(ln))
    return md, report, usage
