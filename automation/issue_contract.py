#!/usr/bin/env python3
"""contract_check.py - lints a Tampa Pulse weekly issue against the writer-to-site contract (rules W01-W28).

It is a faithful Python replica of what the site does with the markdown (site/lib/newsletter-parser.ts,
newsletter-email.ts, newsletter-engine.ts submitDraft, app/newsletter/[issue]/page.tsx). Standard library only.
Run it with the isolated flag:  python -I contract_check.py ...

  python -I contract_check.py draft-2026-12-04.md                 lint one draft (file name is checked too)
  python -I contract_check.py FILE --no-substance                 skip the W11/W28 substance floors
  python -I contract_check.py FILE --json                         machine readable findings
  python -I contract_check.py --corpus DIR                        lint every issue-*.md in DIR (summary table)
  python -I contract_check.py --selftest mutations.json           every mutation must trip its rule, base must be clean
  python -I contract_check.py --metrics DIR                       print the substance distribution of the rich corpus

Exit code 1 when any FATAL or LOSS finding exists (or any WARN with --strict), so a generator can gate on it.

Severities
  FATAL  the draft route refuses the draft, or the file is not picked up by the workflow
  LOSS   accepted, but content is silently dropped
  WARN   accepted and shown, but renders badly or breaks house style
  INFO   a fact the writer should know (nothing to fix)
"""
import argparse
import datetime
import json
import os
import re
import statistics
import sys

SEV_ORDER = {"FATAL": 0, "LOSS": 1, "WARN": 2, "INFO": 3}
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]
MAX_MARKDOWN_CHARS = 100_000
MAX_SHOWN_IMAGES = 3

# Substance floors for --substance (W11, W28). Derived from the owner's rich issues (6-13, 17-19, 21-30),
# see format-constraints.md section 6. "floor" = about the 25th percentile of the rich issues (warn below),
# "target" = about the median (info below).
FLOORS = {
    "greeting_words": (93, 104),
    "proTip_words": (63, 77),
    "glance_items": (7, 7),
    "glance_words_per_item": (13, 14),
    "proTips_items": (6, 6),
    "proTips_words_per_item": (33, 42),
    "digest_items": (7, 7),
    "digest_words_per_item": (23, 33),
    "gems_items": (5, 5),
    "gems_words_per_item": (33, 40),
    "roundup_items": (9, 11),
    "roundup_words_per_item": (14, 16),
    "pick_words": (126, 182),
    "total_words": (1452, 1594),
    "email_words": (431, 445),
}
OPTIONAL_FLOORS = {"pick_words"}  # only checked when the section is present

class Finding:
    def __init__(self, rule, sev, line, msg):
        self.rule, self.sev, self.line, self.msg = rule, sev, line, msg

    def as_dict(self):
        return {"rule": self.rule, "severity": self.sev, "line": self.line, "message": self.msg}

    def __str__(self):
        where = f"line {self.line}" if self.line else "file"
        return f"{self.sev:5} {self.rule} {where}: {self.msg}"


# ---------------------------------------------------------------- JS-faithful helpers

def jstrim(s):
    return re.sub(r"^[\s\ufeff]+|[\s\ufeff]+$", "", s)


def utf16_len(s):
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def ordinal(n):
    if 11 <= n % 100 <= 13:
        return "th"
    return {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")


def words(s):
    s = re.sub(r"[*>]", "", s)
    return len([w for w in re.split(r"\s+", s) if w])


class Sec:
    def __init__(self, idx, line, text):
        self.idx, self.line, self.text = idx, line, text
        self.lines = text.split("\n")
        self.first = self.lines[0].strip() if self.lines else ""
        self.label = None
        self.data = {}


SEP = re.compile(r"\r?\n---\r?\n")


def split_sections(text):
    """Same split as splitBySections (text is already CRLF-normalised). Returns Sec objects with line numbers."""
    chunks, last = [], 0
    for m in SEP.finditer(text):
        chunks.append((last, text[last:m.start()]))
        last = m.end()
    chunks.append((last, text[last:]))
    out = []
    for i, (off, raw) in enumerate(chunks):
        lead = len(raw) - len(raw.lstrip())
        out.append(Sec(i, text.count("\n", 0, off + lead) + 1, jstrim(raw)))
    return out


# ---------------------------------------------------------------- the parser replica

BANNER_RE = re.compile(r"^\[!\[([^\]]*)\]\(([^)]*)\)\]\(([^)]*)\)$")
IMG_RE = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)")
NOT_GREETING_START = ("#", ">", "!", "[", "|", "-", "*Tampa Pulse", "*Know someone")


def is_safe_url(url):
    if re.search(r"[\u0000- \\]", url):
        return False
    return bool(re.match(r"(?i)^https://", url) or re.match(r"^/(?!/)", url))


def bullet_items(sec):
    items = []
    for i, line in enumerate(sec.lines):
        t = line.strip()
        if t.startswith("- "):
            items.append((t[2:], sec.line + i))
    return items


def numbered_items(sec):
    items = []
    for i, line in enumerate(sec.lines):
        m = re.match(r"^\d+\.\s+(.+)", line.strip())
        if m:
            items.append((m.group(1), sec.line + i))
    return items


def classify(sec, st):
    """Replicates the ordered if-chain of parseNewsletterMarkdown. Returns the label (and fills sec.data)."""
    f, L, text = sec.first, sec.lines, sec.text
    d = sec.data
    if f == "# Tampa Pulse":
        d["subtitle"], d["dates"], d["h2"] = "", [], 0
        for i, line in enumerate(L):
            if line.startswith("## "):
                d["subtitle"] = line[3:].strip()
                d["h2"] += 1
            if line.startswith("### ") and "Recap" not in line:
                d["dates"].append((line[4:].strip(), sec.line + i))
        d["dateRange"] = d["dates"][-1][0] if d["dates"] else ""
        return "header"
    if f.startswith("[!"):
        m = BANNER_RE.match(f)
        if m:
            d["banner"] = {"alt": m.group(1), "src": m.group(2), "href": m.group(3)}
            return "banner"
    if (not f.startswith(NOT_GREETING_START)) and utf16_len(f) > 50 and not st["greeting"]:
        st["greeting"] = True
        d["text"] = text
        return "greeting"
    if "Recap" in f and f.startswith("###"):
        d["text"] = "\n".join(L[1:]).strip()
        return "recap"
    if "Pro Tip" in f and "Pro Tips" not in f and f.startswith("###"):
        rest = "\n".join(L[1:]).strip()
        bq = "\n".join(re.sub(r"^>\s?", "", l) for l in rest.split("\n")).strip()
        d["raw"] = rest
        d["text"] = re.sub(r"^\*|\*$", "", bq).strip()
        return "proTip"
    if "at a Glance" in f or "At a Glance" in f:
        d["items"] = numbered_items(sec)
        return "glance"
    if "Weather Whisper" in f:
        return "weather"
    if "Pro Tips" in f and f.startswith("###"):
        d["items"] = bullet_items(sec)
        return "proTips"
    if f.startswith("!["):
        m = IMG_RE.search(text)
        d["image"] = {"alt": m.group(1), "src": m.group(2)} if m else None
        return "image"
    if "In Today's Pulse" in f or "In Todays Pulse" in f:
        d["items"] = bullet_items(sec)
        return "teaser"
    if "On the Water" in f and f.startswith("###"):
        d["items"] = bullet_items(sec)
        return "water"
    if "Digest" in f and f.startswith("###") and "Civic" not in f and "Community" not in f:
        d["items"] = bullet_items(sec)
        return "digest"
    if "Hidden Gem" in f:
        d["items"] = bullet_items(sec)
        return "gems"
    if "Community Pick" in f:
        return "pick"
    if "Local Business" in f or "New in Town" in f:
        d["items"] = bullet_items(sec)
        return "newtown"
    if "Civic" in f and f.startswith("###"):
        d["items"] = bullet_items(sec)
        return "civic"
    if "Upcoming" in f and "Feature" in f:
        d["items"] = bullet_items(sec)
        return "upcoming"
    if "Happenin" in f or "Event Roundup" in f:
        d["items"] = bullet_items(sec)
        return "roundup"
    if (not f.startswith(("#", ">", "!", "*Tampa Pulse", "*Know someone")) and utf16_len(f) > 20
            and ("Marv" in text or "See you next" in text) and st["greeting"]):
        return "closing"
    if f.startswith("*Tampa Pulse"):
        return "footer"
    return "dropped"


HEADING_LABELS = {
    "recap": "Recap + Teaser", "proTip": "Pro Tip", "glance": "This Week at a Glance", "weather": "Weather Whisper",
    "proTips": "Marv's Tampa Pro Tips", "teaser": "In Today's Pulse", "water": "On the Water", "digest": "Digest",
    "gems": "Hidden Gems", "pick": "Community Pick", "newtown": "New in Town", "civic": "Civic & Community Digest",
    "upcoming": "Upcoming Themed Features", "roundup": "What's Happenin'. Event Roundup",
}

LIST_LABELS = ("teaser", "water", "digest", "gems", "proTips", "newtown", "civic", "upcoming", "roundup")


def parse_weather(sec):
    text = sec.text
    pipe = text.find("|")
    d = {"intro": None, "rows": [], "problems": []}
    nl = text.find("\n")
    start = nl + 1 if nl >= 0 else 0
    if pipe > 0:
        d["intro"] = text[start:pipe].strip()
        ls = text.rfind("\n", 0, pipe) + 1
        if not text[ls:].startswith("|"):
            d["problems"].append(("intro", "the weather intro contains a '|' so it is cut off at that character"))
    first_pipe_line_seen = False
    for i, line in enumerate(sec.lines):
        ln = sec.line + i
        if i == 0:
            continue
        if line.lstrip().startswith("|") and not line.startswith("|"):
            d["problems"].append(("row", f"line {ln}: table row is indented, so it is ignored"))
            continue
        if not line.startswith("|"):
            continue
        hdr = line.startswith("|--") or "Day |" in line or "High/Low" in line
        if hdr:
            if line.startswith("|--"):
                first_pipe_line_seen = True
                continue
            if first_pipe_line_seen:
                d["problems"].append(("row", f"line {ln}: this row contains 'Day |' or 'High/Low' so it is dropped as a header"))
            first_pipe_line_seen = True
            continue
        first_pipe_line_seen = True
        cells = [c.strip() for c in line.split("|") if c.strip()]
        if cells and all(re.fullmatch(r":?-+:?", c) for c in cells):
            d["problems"].append(("row", f"line {ln}: separator row must start with '|--' (this one shows as a data row)"))
        if len(cells) >= 4:
            d["rows"].append({"day": cells[0], "emoji": cells[1], "hiLo": cells[2], "conditions": cells[3], "line": ln,
                              "extra": len(cells) > 4})
        else:
            d["problems"].append(("row", f"line {ln}: only {len(cells)} non-empty cells (an empty cell or a 3 column row); the row is dropped"))
    return d


def parse_pick(sec):
    title, body = "", []
    body_idx = []
    for i, line in enumerate(sec.lines):
        if line.startswith("### "):
            title = line[4:].strip()
        elif line.startswith("**Community Pick:"):
            title = line.replace("**", "").strip()
        elif line.strip():
            body.append(line)
            body_idx.append(i)
    title = re.sub(r"^[^\w]*Community Pick[:\s]*", "", title, flags=re.A)
    title = re.sub(r"^[^\w]*", "", title, flags=re.A).strip()
    para = "\n".join(re.sub(r"^>\s?", "", l) for l in body).strip()
    # paragraphs the writer meant: chunks of non-heading lines separated by a blank line
    chunks, cur = 0, False
    for i, line in enumerate(sec.lines):
        if line.startswith("### ") or line.startswith("**Community Pick:"):
            continue
        if line.strip() in ("", ">"):
            cur = False
        elif not cur:
            chunks += 1
            cur = True
    return {"title": title, "text": para, "paras": len([p for p in para.split("\n\n") if p.strip()]) if para else 0,
            "source_chunks": chunks, "body_lines": [(sec.lines[i], sec.line + i) for i in body_idx]}


# ---------------------------------------------------------------- the linter

def lint(raw, path=None, issue_date=None, substance=True, today=None):
    F = []

    def add(rule, sev, line, msg):
        F.append(Finding(rule, sev, line, msg))

    metrics = {}
    text = raw
    # ---- W01 file level
    if path is not None:
        base = os.path.basename(path)
        m = re.fullmatch(r"draft-(\d{4}-\d{2}-\d{2})\.md", base)
        if not m:
            add("W01", "FATAL", 0, f"file name '{base}' is not draft-YYYY-MM-DD.md; the workflow finds no draft or cannot read the date")
        else:
            issue_date = issue_date or m.group(1)
            try:
                dd = datetime.date.fromisoformat(m.group(1))
                t = today or datetime.date.today()
                if not (t - datetime.timedelta(days=1) <= dd <= t + datetime.timedelta(days=10)):
                    add("W01", "WARN", 0, f"issue date {dd} is outside yesterday..today+10 days ({t}); the draft route would refuse it (UTC clock)")
            except ValueError:
                add("W01", "FATAL", 0, f"{m.group(1)} is not a real calendar date; the draft route refuses it")
    # ---- W02 encoding, start, size
    if text.startswith("\ufeff"):
        add("W02", "FATAL", 1, "file starts with a UTF-8 BOM; the draft route requires the text to start with '# Tampa Pulse'")
    elif not text.startswith("# Tampa Pulse"):
        add("W02", "FATAL", 1, "text does not start with '# Tampa Pulse' at character 0 (leading blank line, spaces or another header)")
    if utf16_len(text) > MAX_MARKDOWN_CHARS:
        add("W02", "FATAL", 0, f"markdown is {utf16_len(text)} characters (UTF-16 units, emoji count as 2); the limit is {MAX_MARKDOWN_CHARS}")
    if "\r" in text:
        add("W02", "WARN", 0, "CRLF line endings (tolerated by the parser, but write LF)")
    norm = text.replace("\r\n", "\n")
    secs = split_sections(norm)

    # ---- W05 separators that are not separators
    for i, line in enumerate(norm.split("\n")):
        s = line.strip()
        if re.fullmatch(r"(?:-{3,}|\*{3,}|_{3,})", s) and line != "---":
            add("W05", "LOSS", i + 1, f"'{line}' is not the exact separator '---' (no spaces, no indent, exactly 3 dashes); the sections on both sides merge into one")
    for sec in secs:
        for i, line in enumerate(sec.lines):
            if line == "---":
                add("W05", "WARN", sec.line + i, "a '---' line was not consumed as a separator (needs a newline before and after); it stays in the text")

    # ---- classify
    st = {"greeting": False}
    for sec in secs:
        sec.label = classify(sec, st)

    # ---- W03 header
    headers = [s for s in secs if s.label == "header"]
    if not headers:
        add("W03", "FATAL", 1, "no header section ('# Tampa Pulse' as the first line of a section)")
        header = None
    else:
        header = headers[0]
        hd = header.data
        if len(headers) > 1:
            add("W03", "WARN", headers[1].line, "a second '# Tampa Pulse' header section; its date line overwrites the first")
        if not hd["dates"]:
            add("W03", "FATAL", header.line, "header has no '### ' date line; the draft route refuses it (missing the date range)")
        elif len(hd["dates"]) > 1:
            add("W03", "LOSS", hd["dates"][0][1], f"header has {len(hd['dates'])} '### ' lines; the LAST one becomes the date range ('{hd['dates'][-1][0]}')")
        if hd["h2"] != 1:
            add("W03", "WARN", header.line, f"header has {hd['h2']} '## ' subtitle lines; expected exactly one ('## The Bay, Simplified')")
        extra = [(i, l) for i, l in enumerate(header.lines[1:], 1) if l.strip() and not l.startswith(("## ", "### "))]
        if extra:
            add("W03", "WARN", header.line + extra[0][0], f"header holds lines the site ignores: {extra[0][1][:40]!r}")
    for s in secs:
        if s.first == "# Tampa Pulse" and any(re.search(r"mock\s*issue", l, re.I) for l in s.lines):
            add("W03", "FATAL", s.line, "the header mentions 'mock issue'; the draft route refuses mock issues")
    date_range = header.data["dateRange"] if header else ""

    # ---- W04 date range
    if date_range:
        mon = "(" + "|".join(MONTHS) + ")"
        p_to = re.fullmatch(mon + r" (\d{1,2})(st|nd|rd|th) to (?:" + mon + r" )?(\d{1,2})(st|nd|rd|th), (\d{4})", date_range)
        p_dash = re.fullmatch(mon + r" (\d{1,2})(st|nd|rd|th)-(?:" + mon + r" )?(\d{1,2})(st|nd|rd|th), (\d{4})", date_range)
        pieces = []
        if p_to:
            g = p_to.groups()
            em_ = g[3] or g[0]
            pieces = [(g[0], g[1], g[2]), (em_, g[4], g[5])]
            sm, sd, ed, yr = g[0], int(g[1]), int(g[4]), int(g[6])
        elif p_dash:
            g = p_dash.groups()
            sm, sd, yr = g[0], int(g[1]), int(g[6])
            em_, ed = g[3] or g[0], int(g[4])
            pieces = [(g[0], g[1], g[2]), (em_, g[4], g[5])]
        else:
            add("W04", "WARN", header.line, f"date range '{date_range}' is not 'Month Dth to Month Dth, YYYY' or 'Month Dth-Dth, YYYY'")
            sm = None
        if sm:
            for (mn, dd, suf) in pieces:
                if dd.startswith("0"):
                    add("W04", "WARN", header.line, f"zero padded day '{dd}{suf}' in the date range (the Python writer bug: '04th')")
                elif ordinal(int(dd)) != suf:
                    add("W04", "WARN", header.line, f"wrong ordinal '{dd}{suf}' (should be '{dd}{ordinal(int(dd))}')")
            try:
                # the year in the header is the year the week ENDS ("December 31st to January 6th, 2027")
                crosses_year = MONTHS.index(em_) < MONTHS.index(sm)
                sdate = datetime.date(yr - (1 if crosses_year else 0), MONTHS.index(sm) + 1, sd)
                edate = datetime.date(yr, MONTHS.index(em_) + 1, ed)
                if (edate - sdate).days != 6:
                    add("W04", "WARN", header.line, f"the range spans {(edate - sdate).days} days; the past issues span 7 days (start + 6)")
                if issue_date and str(sdate) != issue_date:
                    add("W04", "WARN", header.line, f"the range starts {sdate} but the issue date is {issue_date} (past issues start on the issue date)")
            except ValueError:
                add("W04", "WARN", header.line, "the date range is not a real calendar date")
        if re.search(r"[–—]", date_range):
            add("W22", "WARN", header.line, "en or em dash in the date range (the site turns it into a hyphen)")

    # ---- W06 / W09 / W25 sections that are dropped, replaced or not recognised
    plain_first_seen = False
    for sec in secs:
        if sec.label == "dropped":
            f = sec.first
            plain = not f.startswith("#")
            keyword_hint = ""
            if f.startswith("[!"):
                continue  # a banner line that does not match; reported under W18 below
            if re.search(r"today.s\s+pulse", f, re.I) or re.search(r"todays\s+pulse", f, re.I):
                add("W19", "LOSS", sec.line, f"'{f[:50]}' is not matched: write exactly \"In Today's Pulse\" with a straight apostrophe; the teaser is dropped")
                continue
            for kw, need in (("On the Water", "###"), ("Recap", "###"), ("Pro Tip", "###"), ("Digest", "###"), ("Civic", "###")):
                if kw in f and not f.startswith("###"):
                    add("W19" if kw == "On the Water" else "W06", "LOSS", sec.line,
                        f"'{f[:50]}' contains '{kw}' but does not start with '###'; the section is dropped")
                    keyword_hint = kw
                    break
            if keyword_hint:
                continue
            if plain:
                if f.startswith(("-", "|", "[", "!", ">", "*")):
                    add("W06", "LOSS", sec.line, f"section starting '{f[:40]}' has no recognised heading and is dropped")
                elif utf16_len(f) <= 50 and not st["greeting"] and not plain_first_seen:
                    add("W09", "LOSS", sec.line, f"first line is {utf16_len(f)} characters; the greeting needs a first line longer than 50, so this paragraph is dropped (a later plain paragraph may become the greeting)")
                else:
                    add("W09", "LOSS", sec.line, f"plain paragraph '{f[:40]}...' is dropped (only ONE greeting is kept; the closing is replaced by the canned sign-off)")
                plain_first_seen = True
            else:
                add("W06", "LOSS", sec.line, f"unknown section heading '{f[:50]}': the whole section ({words(sec.text)} words) is dropped")
        elif sec.label == "closing":
            add("W25", "INFO", sec.line, f"closing paragraph ({words(sec.text)} words) is never shown; the site prints a canned Marv sign-off for this issue number")
        elif sec.label == "footer":
            add("W25", "INFO", sec.line, "'*Tampa Pulse...' footer lines are parsed but printed nowhere (the email and page add their own footer)")
        elif sec.label == "greeting" and not plain_first_seen:
            plain_first_seen = True
        elif sec.label == "image" and sec.data.get("image") is None:
            add("W18", "LOSS", sec.line, "image line could not be parsed (alt text containing ']' or a missing '(url)'); the picture is dropped")

    # ---- W07 duplicates
    seen = {}
    for sec in secs:
        if sec.label in ("header", "image", "closing", "footer", "dropped", "greeting"):
            continue
        seen.setdefault(sec.label, []).append(sec)
    for lab, ss in seen.items():
        if len(ss) > 1:
            add("W07", "LOSS", ss[0].line, f"section '{HEADING_LABELS.get(lab, lab)}' appears {len(ss)} times (lines {', '.join(str(s.line) for s in ss)}); only the LAST one is kept")

    by = {lab: ss[-1] for lab, ss in seen.items()}
    greeting_sec = next((s for s in secs if s.label == "greeting"), None)

    # ---- W09 greeting
    if greeting_sec is None:
        add("W09", "FATAL", 0, "no greeting: the draft route refuses it (first line of a plain paragraph section must be longer than 50 characters)")
    else:
        g = greeting_sec.text
        if "\n\n" in g:
            add("W09", "WARN", greeting_sec.line, "greeting has several paragraphs; the email and page print them as ONE run-on paragraph (blank lines collapse)")
        if len(greeting_sec.lines) > 1 and "\n\n" not in g:
            pass
        idx_g = secs.index(greeting_sec)
        # the greeting must come before the closing paragraph; a closing before it would be the greeting
    # ---- W10 glance
    if "glance" not in by:
        add("W10", "FATAL", 0, "no 'This Week at a Glance' section; the draft route refuses it")
    else:
        gs = by["glance"]
        items = gs.data["items"]
        if not items:
            add("W10", "FATAL", gs.line, "'This Week at a Glance' has no numbered items ('1. text'); the draft route refuses it")
        if not 7 <= len(items) <= 10:
            add("W10", "WARN", gs.line, f"{len(items)} glance items; every past issue has 7 to 10 (7 is the norm)")
        for i, line in enumerate(gs.lines[1:], 1):
            t = line.strip()
            if not t or re.match(r"^\d+\.\s+.+", t):
                continue
            if re.match(r"^\d+\)", t):
                add("W13", "LOSS", gs.line + i, f"glance item written '{t[:20]}...' with ')' is dropped; use '2. text'")
            elif t.startswith(("- ", "* ", "+ ")):
                add("W13", "LOSS", gs.line + i, "glance item written as a bullet is dropped; use '2. text'")
            else:
                add("W13", "LOSS", gs.line + i, f"line '{t[:30]}' in the glance list is not '<number>. text' and is dropped (wrapped continuation lines are lost)")
        if items:
            first = items[0][0]
            name = first.split(" at ")[0].replace("**", "").strip()
            if len(name) <= 10:
                add("W26", "WARN", items[0][1], f"first glance item gives '{name}' before ' at ' ({len(name)} chars); the page title needs more than 10 characters, so it falls back to 'Tampa Pulse Issue #N'")

    # ---- W12 list sections
    for lab in LIST_LABELS:
        if lab not in by:
            continue
        sec = by[lab]
        for i, line in enumerate(sec.lines[1:], 1):
            if not line.strip():
                continue
            t = line.strip()
            ln = sec.line + i
            if t.startswith("- "):
                if line[0] in " \t":
                    add("W12", "WARN", ln, f"nested/indented bullet in '{HEADING_LABELS[lab]}' is promoted to a top level item")
                continue
            if re.match(r"^[*+]\s", t):
                add("W12", "LOSS", ln, f"'{t[:1]}' bullet in '{HEADING_LABELS[lab]}' is dropped; every item must start with '- '")
            elif re.match(r"^\d+[.)]\s", t):
                add("W12", "LOSS", ln, f"numbered line in '{HEADING_LABELS[lab]}' is dropped; use '- '")
            elif t.startswith("|"):
                add("W12", "LOSS", ln, f"table line in '{HEADING_LABELS[lab]}' is dropped; tables only work in the weather section")
            elif line[0] in " \t":
                add("W12", "LOSS", ln, f"indented continuation line '{t[:30]}' in '{HEADING_LABELS[lab]}' is dropped; keep each item on ONE line")
            else:
                add("W12", "LOSS", ln, f"line '{t[:30]}' in '{HEADING_LABELS[lab]}' does not start with '- ' and is dropped (no intro or outro text in a list section)")

    # ---- W14 weather
    wx = None
    if "weather" in by:
        wsec = by["weather"]
        wx = parse_weather(wsec)
        if wsec.text.find("|") == -1:
            add("W14", "LOSS", wsec.line, "weather section has no table at all; the whole block (intro included) is hidden")
        for kind, msg in wx["problems"]:
            add("W14", "LOSS", wsec.line, msg)
        if wx["intro"] is None and wsec.text.find("|") != -1 and wsec.text.find("|") == 0:
            pass
        if wx["intro"] == "" and wx["rows"]:
            add("W14", "WARN", wsec.line, "weather has no intro sentence above the table (every past issue has one)")
        if len(wx["rows"]) != 7 and wx["rows"]:
            add("W14", "WARN", wsec.line, f"{len(wx['rows'])} weather rows; the 7-Day Weather Whisper needs 7 (Thu..Wed)")
        for r in wx["rows"]:
            if r["extra"]:
                add("W14", "WARN", r["line"], "row has more than 4 cells; cells after the 4th are ignored (a '|' inside the conditions cuts it off)")
        if wx["rows"]:
            for r in wx["rows"]:
                for k in ("hiLo", "conditions"):
                    if "*" in r[k]:
                        add("W16", "WARN", r["line"], f"asterisks in weather {k}: shown literally on the page")
        if wx["intro"] and "*" in wx["intro"]:
            add("W16", "WARN", wsec.line, "asterisks in the weather intro: shown literally on the page")

    # ---- W15 pro tip
    if "proTip" in by:
        ps = by["proTip"]
        tip = ps.data["text"]
        if "\n\n" in tip:
            add("W15", "WARN", ps.line, "Pro Tip has several paragraphs; they print as ONE paragraph, and the italic markers are left as literal '*'")
        if "*" in tip:
            add("W15", "WARN", ps.line, "asterisks inside the Pro Tip are shown literally (only the outer *...* pair is stripped); write one '> *text*' line with no other '*'")
        if not tip:
            add("W15", "WARN", ps.line, "empty Pro Tip")
        for i, line in enumerate(ps.lines[1:], 1):
            if line.strip() and not line.startswith(">"):
                add("W15", "INFO", ps.line + i, "Pro Tip line without '>' (works, but the corpus writes '> *...*')")
                break

    # ---- W16 recap
    if "recap" in by:
        rs = by["recap"]
        if "\n\n" in rs.data["text"]:
            add("W16", "WARN", rs.line, "Recap has several paragraphs; the page prints them as ONE run-on paragraph")
        if "*" in rs.data["text"]:
            add("W16", "WARN", rs.line, "asterisks in the Recap are shown literally on the page (the Recap is not in the email)")

    # ---- W17 community pick
    pk = None
    if "pick" in by:
        ps = by["pick"]
        pk = parse_pick(ps)
        if pk["title"].lower().startswith("of the week"):
            add("W17", "WARN", ps.line, "heading 'Community Pick of the Week' leaves the title 'of the Week'; write '### ⭐ Community Pick: <Name of the person or place>'")
        elif not pk["title"]:
            add("W17", "WARN", ps.line, "Community Pick has no name; write '### ⭐ Community Pick: <Name>'")
        if "*" in pk["title"]:
            add("W16", "WARN", ps.line, "asterisks in the Community Pick name are shown literally")
        if pk["paras"] < pk["source_chunks"]:
            add("W17", "WARN", ps.line, f"{pk['source_chunks']} paragraphs in the file render as {pk['paras']}: blank lines are dropped; separate paragraphs with a line holding only '>'")
        for ln_text, ln in pk["body_lines"]:
            if ln_text.lstrip().startswith("#"):
                add("W17", "WARN", ln, "a heading line other than '### ' becomes body text")
        if not pk["text"]:
            add("W17", "WARN", ps.line, "Community Pick has no body")

    # ---- W18 images and banner
    imgs = [s for s in secs if s.label == "image"]
    for k, s in enumerate(imgs):
        im = s.data.get("image")
        if im is None:
            continue
        if k >= MAX_SHOWN_IMAGES:
            add("W18", "LOSS", s.line, f"image number {k + 1} is never shown (the page has 3 picture slots: after Marv's Pro Tips, after Hidden Gems, after the roundup)")
        elif not is_safe_url(im["src"]):
            add("W18", "LOSS", s.line, f"image address '{im['src'][:40]}' is hidden: only https:// or a /path on the site, with no spaces or backslashes")
        extra = [l for l in s.lines[1:] if l.strip()]
        if extra:
            add("W18", "LOSS", s.line + 1, f"extra line(s) under the image ('{extra[0][:30]}') are dropped; the alt text is the only caption (shown under the picture)")
        if s.lines[0].strip() != IMG_RE.search(s.text).group(0):
            add("W18", "WARN", s.line, "text after the image markdown (or a ')' in the address) is dropped")
        if not im["alt"].strip():
            add("W18", "WARN", s.line, "empty alt text; the alt text is the caption under the picture")
    for s in secs:
        if s.label == "dropped" and s.first.startswith("[!"):
            add("W18", "LOSS", s.line, "banner line is not exactly '[![alt](https://image)](https://link)' on a line of its own; the banner is dropped (no trailing text)")
        if s.label == "banner":
            b = s.data["banner"]
            if not (is_safe_url(b["src"]) and is_safe_url(b["href"])):
                add("W18", "LOSS", s.line, "banner image or link address is not https:// or a /path; the banner is hidden")
            if len([l for l in s.lines[1:] if l.strip()]):
                add("W18", "LOSS", s.line + 1, "extra lines under the banner are dropped")
    if len([s for s in secs if s.label == "banner"]) > 1:
        add("W18", "WARN", 0, "more than one banner section; only the last one is used")
    for s in secs:
        if s.label not in ("image", "closing", "footer", "dropped", "banner") and s.first != "# Tampa Pulse":
            for i, line in enumerate(s.lines):
                if line.strip().startswith("![") and i > 0 and s.label not in LIST_LABELS:
                    add("W18", "LOSS", s.line + i, "image inside a text section is never shown (an image needs a section of its own)")

    # ---- W19 optional sections that change the email
    if "teaser" not in by:
        add("W19", "WARN", 0, "no \"In Today's Pulse\" section; the email teaser box then repeats glance items 1-3 word for word (write 3-4 teaser bullets)")
    elif len(by["teaser"].data["items"]) == 0:
        add("W19", "WARN", by["teaser"].line, "\"In Today's Pulse\" has no '- ' bullets; the email falls back to glance items 1-3")
    if "water" not in by:
        add("W19", "INFO", 0, "no '### 🌊 On the Water' section (optional; only issue 30 had one)")

    # ---- displayed text inventory for the inline rules
    disp = []  # (field, text, line, mode)  mode: plain-on-site | inline | other

    def put(field, t, ln, mode):
        disp.append((field, t, ln, mode))

    if greeting_sec:
        put("greeting", greeting_sec.text, greeting_sec.line, "plain")
    for lab in ("teaser", "glance"):
        if lab in by:
            for t, ln in by[lab].data["items"]:
                put(lab, t, ln, "plain")
    if "recap" in by:
        put("recap", by["recap"].data["text"], by["recap"].line, "plain")
    if "proTip" in by:
        put("proTip", by["proTip"].data["text"], by["proTip"].line, "plain")
    if wx:
        if wx["intro"]:
            put("weatherIntro", wx["intro"], by["weather"].line, "plain")
        for r in wx["rows"]:
            put("weather", r["hiLo"] + " " + r["conditions"], r["line"], "plain")
    for lab in LIST_LABELS:
        if lab in by:
            for t, ln in by[lab].data["items"]:
                put(lab, t, ln, "inline")
    if pk:
        put("pickTitle", pk["title"], by["pick"].line, "plain")
        put("pickBody", pk["text"], by["pick"].line, "inline")
    for s in imgs:
        if s.data.get("image"):
            put("imageAlt", s.data["image"]["alt"], s.line, "plain")
    if header and header.data["subtitle"]:
        put("subtitle", header.data["subtitle"], header.line, "plain")

    for field, t, ln, mode in disp:
        # W20 asterisks in fields the page prints plain but the email bolds
        if field in ("greeting", "glance", "teaser") and "*" in t:
            add("W20", "WARN", ln, f"asterisks in {field}: the email shows bold but the live page prints the '*' characters literally; write plain text")
        # W21 links, html, inline images
        if re.search(r"\[[^\]]+\]\([^)]*\)", t):
            add("W21", "WARN", ln, f"markdown link in {field}: shown literally as '[text](url)' in the email and the page; write the plain words (no link support)")
        elif re.search(r"</?[a-zA-Z][^>]*>", t):
            add("W21", "WARN", ln, f"html tag in {field}: shown as literal text in the email and on the page")
        elif re.search(r"!\[", t):
            add("W21", "WARN", ln, f"inline image markdown in {field}: shown literally")
        elif re.search(r"https?://|www\.", t):
            add("W21", "INFO", ln, f"bare web address in {field}: printed as plain text, not clickable")
        # W22 dashes
        if re.search(r"[–—]", t):
            add("W22", "WARN", ln, f"em or en dash in {field}: the page turns it into a hyphen but the email prints it as written; use a period, comma or hyphen")
        # W23 stray markup
        stripped = re.sub(r"\*\*[^*]+\*\*", "", t)
        for span in re.finditer(r"(?<!\*)\*([^*]+)\*(?!\*)", stripped):
            if mode == "inline" and field != "pickBody" and (span.group(1) != span.group(1).strip()):
                add("W23", "WARN", ln, f"stray asterisks in {field} ('{span.group(0)[:20]}') turn into italics")
        if mode == "inline":
            left = re.sub(r"\*\*[^*]+\*\*", "", t)
            left = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", "", left)
            if "*" in left:
                add("W23", "WARN", ln, f"unbalanced or nested asterisks in {field}; the '*' characters are printed literally")
            if re.search(r"\*\*[^*]*\*[^*]+\*[^*]*\*\*", t) or "***" in t:
                add("W23", "WARN", ln, f"nested bold/italic in {field} does not render (the email and the page differ)")
        if re.search(r"~~[^~]+~~|`[^`]+`|(?<![A-Za-z0-9])__[^_]+__|(?<![A-Za-z0-9])_[^_\s][^_]*_(?![A-Za-z0-9])", t):
            add("W23", "WARN", ln, f"markdown the site does not support (~~strike~~, `code`, _underscores_) in {field}: printed literally")
        # W24 entities
        if re.search(r"&(?:[A-Za-z]+|#\d+|#x[0-9A-Fa-f]+);", t):
            add("W24", "WARN", ln, f"HTML entity in {field}: write the real character; the email escapes '&' again so '&amp;' prints as '&amp;'")

    # ---- W27 pro tips bold
    if "proTips" in by and any("**" in t for t, _ in by["proTips"].data["items"]):
        add("W27", "INFO", by["proTips"].line, "Marv's Pro Tips: the parser strips '**' (the lead word is NOT bold on the page); fine, but do not count on emphasis there")

    # ---- W08 expected sections
    core = [("proTip", "Pro Tip"), ("glance", "This Week at a Glance"), ("weather", "7-Day Weather Whisper"),
            ("proTips", "Marv's Tampa Pro Tips"), ("digest", "Digest"), ("gems", "Hidden Gems"), ("roundup", "Event Roundup")]
    for lab, nm in core:
        if lab not in by:
            add("W08", "WARN", 0, f"missing section '{nm}' (present in all 50 past issues)")
    if len(imgs) == 0:
        add("W08", "INFO", 0, "no image sections (25 of the 50 past issues have 2 or 3 pictures; issues 14-16, 20, 21 and 31-48 have none)")

    # ---- metrics
    def wlist(lab):
        return [words(t) for t, _ in by[lab].data["items"]] if lab in by else []

    mt = {
        "greeting_words": words(greeting_sec.text) if greeting_sec else 0,
        "recap_words": words(by["recap"].data["text"]) if "recap" in by else 0,
        "proTip_words": words(by["proTip"].data["text"]) if "proTip" in by else 0,
        "glance_items": len(by["glance"].data["items"]) if "glance" in by else 0,
        "proTips_items": len(by["proTips"].data["items"]) if "proTips" in by else 0,
        "digest_items": len(by["digest"].data["items"]) if "digest" in by else 0,
        "gems_items": len(by["gems"].data["items"]) if "gems" in by else 0,
        "roundup_items": len(by["roundup"].data["items"]) if "roundup" in by else 0,
        "pick_words": words(pk["text"]) if pk else 0,
        "weather_rows": len(wx["rows"]) if wx else 0,
        "images": len(imgs),
    }
    for lab, key in (("glance", "glance"), ("proTips", "proTips"), ("digest", "digest"), ("gems", "gems"), ("roundup", "roundup")):
        w = wlist(lab)
        mt[key + "_words_per_item"] = int(statistics.median(w)) if w else 0
    total = sum(words(t) for f_, t, _, _ in disp if f_ not in ("imageAlt", "subtitle"))
    mt["total_words"] = total
    email_fields = ("teaser", "greeting", "glance", "water", "digest")
    em = sum(words(t) for f_, t, _, _ in disp if f_ in email_fields)
    if "teaser" not in by:
        em += sum(words(t) for t, _ in by["glance"].data["items"][:3]) if "glance" in by else 0
    mt["email_words"] = em
    metrics.update(mt)

    # ---- W11 / W28 substance floors
    if substance:
        for key, (floor, target) in FLOORS.items():
            v = mt.get(key, 0)
            if key in OPTIONAL_FLOORS and v == 0:
                continue
            rule = "W28" if key == "email_words" else "W11"
            if v < floor:
                add(rule, "WARN", 0, f"{key} = {v}, below the rich-issue floor {floor} (median of the rich issues is about {target})")
            elif v < target:
                add(rule, "INFO", 0, f"{key} = {v}, below the rich-issue median {target}")

    F.sort(key=lambda x: (SEV_ORDER[x.sev], x.rule, x.line))
    return F, metrics, by, secs


def read_file(path):
    b = open(path, "rb").read()
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return b.decode("utf-8", "replace")


def summarize(F):
    c = {k: 0 for k in SEV_ORDER}
    for f in F:
        c[f.sev] += 1
    return c


# ---------------------------------------------------------------- modes

def mode_file(args):
    raw = read_file(args.file)
    F, mt, _, _ = lint(raw, path=args.file, issue_date=args.issue_date, substance=not args.no_substance)
    if args.json:
        print(json.dumps({"file": args.file, "findings": [f.as_dict() for f in F], "metrics": mt}, ensure_ascii=False, indent=1))
    else:
        for f in F:
            if args.quiet and f.sev == "INFO":
                continue
            print(f)
        c = summarize(F)
        print(f"-- {c['FATAL']} FATAL, {c['LOSS']} LOSS, {c['WARN']} WARN, {c['INFO']} INFO")
        print("-- metrics: " + ", ".join(f"{k}={v}" for k, v in mt.items()))
    bad = summarize(F)
    return 1 if (bad["FATAL"] or bad["LOSS"] or (args.strict and bad["WARN"])) else 0


def mode_corpus(args):
    files = sorted(f for f in os.listdir(args.corpus) if f.endswith(".md"))
    rows = []
    for fn in files:
        raw = read_file(os.path.join(args.corpus, fn))
        m = re.match(r"issue-(\d+)-(\d{4}-\d{2}-\d{2})\.md", fn)
        F, mt, _, _ = lint(raw, path=None, issue_date=m.group(2) if m else None, substance=False)
        c = summarize(F)
        rules = {}
        for f in F:
            if f.sev != "INFO":
                rules.setdefault(f.rule, []).append(f.sev[0])
        rows.append((fn, c, rules, mt))
        if args.verbose:
            print(f"== {fn}")
            for f in F:
                print("   ", f)
    print("| file | FATAL | LOSS | WARN | rules (severity letters) |")
    print("|---|---|---|---|---|")
    for fn, c, rules, mt in rows:
        rs = "; ".join(f"{r}{''.join(sorted(set(v)))}x{len(v)}" for r, v in sorted(rules.items()))
        print(f"| {fn} | {c['FATAL']} | {c['LOSS']} | {c['WARN']} | {rs} |")
    return 0


def mode_metrics(args):
    rich_ids = set(list(range(6, 14)) + [17, 18, 19] + list(range(21, 31)))
    rows = []
    for fn in sorted(os.listdir(args.metrics)):
        m = re.match(r"issue-(\d+)-(\d{4}-\d{2}-\d{2})\.md", fn)
        if not m or int(m.group(1)) not in rich_ids:
            continue
        # for 26 and 27 only the long version (the file with the larger size)
        rows.append((int(m.group(1)), fn, os.path.getsize(os.path.join(args.metrics, fn))))
    best = {}
    for n, fn, sz in rows:
        if n not in best or sz > best[n][1]:
            best[n] = (fn, sz)
    data = []
    for n, (fn, sz) in sorted(best.items()):
        F, mt, _, _ = lint(read_file(os.path.join(args.metrics, fn)), substance=False)
        data.append((n, mt))
    keys = list(data[0][1].keys())
    print(f"rich issues measured: {len(data)} ({', '.join(str(n) for n, _ in data)})")
    print("| metric | min | p25 | median | p75 | max |")
    print("|---|---|---|---|---|---|")
    for k in keys:
        v = sorted(m[k] for _, m in data)
        q = statistics.quantiles(v, n=4, method="inclusive")
        print(f"| {k} | {v[0]} | {q[0]:.0f} | {statistics.median(v):.0f} | {q[2]:.0f} | {v[-1]} |")
    return 0


def mode_cross(args):
    """Compare this replica's parse of every corpus file with the REAL parser's counts recorded in results.json."""
    res = json.load(open(args.cross[0], encoding="utf-8"))
    bad = 0
    checked = 0
    for r in res:
        raw = read_file(os.path.join(args.cross[1], r["file"]))
        F, mt, by, secs = lint(raw, substance=False)
        fld = r["fields"]
        imgs = [s for s in secs if s.label == "image" and s.data.get("image")]
        banner = 1 if any(s.label == "banner" for s in secs) else 0
        pk = parse_pick(by["pick"]) if "pick" in by else None
        wx = parse_weather(by["weather"]) if "weather" in by else None
        mine = {
            "glance": mt["glance_items"], "weatherRows": len(wx["rows"]) if wx else 0, "proTips": mt["proTips_items"],
            "images": len(imgs), "banner": banner, "inTodaysPulse": len(by["teaser"].data["items"]) if "teaser" in by else 0,
            "onTheWater": len(by["water"].data["items"]) if "water" in by else 0, "digest": mt["digest_items"],
            "hiddenGems": mt["gems_items"], "communityPickParas": pk["paras"] if pk else 0,
            "communityPickTitle": pk["title"] if pk else "",
            "localBusiness": len(by["newtown"].data["items"]) if "newtown" in by else 0,
            "civic": len(by["civic"].data["items"]) if "civic" in by else 0,
            "upcoming": len(by["upcoming"].data["items"]) if "upcoming" in by else 0, "roundup": mt["roundup_items"],
        }
        diffs = [f"{k}: real={fld[k]!r} replica={v!r}" for k, v in mine.items() if k in fld and fld[k] != v]
        gw = abs(fld["greetingWords"] - mt["greeting_words"])
        if gw > 3:
            diffs.append(f"greetingWords: real={fld['greetingWords']} replica={mt['greeting_words']}")
        checked += 1
        if diffs:
            bad += 1
            print(f"DIFF {r['id']} ({r['file']}): " + "; ".join(diffs))
    print(f"crosscheck: {checked - bad}/{checked} corpus files give the same section counts, titles and media as the real parser")
    return 0 if bad == 0 else 1


def mode_selftest(args):
    cases = json.load(open(args.selftest, encoding="utf-8"))
    ok = True
    n_pass = 0
    for c in cases:
        md = c["markdown"]
        F, _, _, _ = lint(md, path=None, issue_date="2026-12-04", substance=False)
        sevs = {(f.rule, f.sev) for f in F}
        real_refused = c["submit"].startswith("refused")
        fatal = any(f.sev == "FATAL" for f in F)
        problems = []
        if c["id"] == "BASE":
            bad = [f for f in F if f.sev in ("FATAL", "LOSS", "WARN")]
            if bad:
                problems.append("clean base is flagged: " + "; ".join(str(f) for f in bad))
            if not any(f.rule == "W25" for f in F):
                problems.append("clean base should carry the INFO W25 closing note")
        else:
            exp = c["rule"]
            if not any(f.rule == exp and f.sev in ("FATAL", "LOSS", "WARN") for f in F):
                problems.append(f"expected {exp} at WARN or worse, got {sorted(sevs)}")
        if real_refused != fatal:
            problems.append(f"real draft verdict is '{c['submit']}' but the linter says FATAL={fatal}")
        if problems:
            ok = False
            print(f"FAIL {c['id']} ({c['desc']}): " + " | ".join(problems))
        else:
            n_pass += 1
            top = [f"{f.rule}:{f.sev}" for f in F if f.sev != "INFO"][:5]
            print(f"ok   {c['id']:5} expected {c.get('rule') or '-':4} real verdict={c['submit'][:42]:42} linter={top}")
    print(f"selftest: {n_pass}/{len(cases)} cases agree")
    return 0 if ok else 1


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?")
    ap.add_argument("--corpus")
    ap.add_argument("--metrics")
    ap.add_argument("--selftest")
    ap.add_argument("--cross", nargs=2, metavar=("RESULTS_JSON", "CORPUS_DIR"))
    ap.add_argument("--issue-date")
    ap.add_argument("--no-substance", action="store_true")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strict", action="store_true")
    ap.add_argument("--quiet", action="store_true", help="hide INFO lines")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return mode_selftest(args)
    if args.cross:
        return mode_cross(args)
    if args.corpus:
        return mode_corpus(args)
    if args.metrics:
        return mode_metrics(args)
    if args.file:
        return mode_file(args)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
