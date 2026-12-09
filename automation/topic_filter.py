"""Topic rules and small text helpers shared by the weekly writer.

Tampa Pulse never covers crime or politics (the owner's standing rule). Two tools:

  is_excluded(text)   the owner's original blocklist, used on NEWS LEADS (headlines from feeds).
                      It is deliberately broad; it also hits harmless words ("ice cream", "news").
  is_political(text)  a narrow check used on EVENTS and on the finished issue, so a family
                      "Ice Cream Festival" is not thrown away but a candidate forum is.

clean() returns outside text as one line. The website reads a draft line by line, so a line break
inside a title could start a section of its own (for example a banner picture with a link).
"""

import re

EXCLUDED_SUBSTRINGS = [
    # People
    'trump', 'biden', 'obama', 'desantis', 'epstein',
    # Political roles
    'governor', 'senator', 'congressional', 'congressman', 'congresswoman',
    'councilman', 'councilwoman', 'councilmember', 'council member',
    'mayoral', 'attorney general', 'sheriff', 'deputy',
    # Political topics
    'politics', 'political', 'republican', 'democrat', 'rnc', 'dnc',
    'reelection', 'reelect', 're-elect', 'reelected', 're-election',
    'incumbent', 'campaign trail',
    'bill passes', 'bill signed', 'legislature', 'legislative',
    # Hot-button issues
    'immigration', 'abortion', 'religious', 'church',
    'charter school', 'canopy mitigation', 'tree canopy',
    # Crime & legal
    'crime', 'criminal', 'police', 'arrest',
    'shooting', 'shot dead', 'murder', 'murdered',
    'killed', 'dead body', 'homicide',
    'lawsuit', 'sued', 'indicted', 'convicted',
    'charged with', 'testify', 'testified', 'subpoena',
    'robbery', 'robbed', 'burglary', 'assault',
    'missing woman', 'missing person', 'missing man', 'missing child',
    # Disasters
    'fatal', 'accident', 'crash',
    # Meta
    'newsletter',
]

# Short or ambiguous tokens: a substring match would over-fire, so these use word boundaries.
EXCLUDED_WORD_REGEX = re.compile(
    r'\b(?:'
    r'ice|'
    r'(?:re-?)?elect(?:s|ed|ing|ion|ions)?|'
    r'vote(?:s|d|r|rs)?|voting|'
    r'candidates?|'
    r'running for|'
    r'mayor(?:s)?|'
    r'gun(?:s|fire|man|men|shot)?|'
    r'gop|'
    r'news\w*|'
    r'deport(?:ed|ation|ations|ing)?|'
    r'border patrol'
    r')\b',
    re.IGNORECASE,
)


def is_excluded(text):
    """True if text contains any term from the owner's crime / politics / news blocklist (broad)."""
    if not text:
        return False
    low = text.lower()
    if any(term in low for term in EXCLUDED_SUBSTRINGS):
        return True
    return bool(EXCLUDED_WORD_REGEX.search(text))


# Narrow list for events and for the finished issue. Matches whole words only.
_POLITICAL = re.compile(
    r'\b(?:election|elections|ballot|ballots|amendment|amendments|referendum|candidate|candidates|'
    r'campaign rally|republican|republicans|democrat|democrats|gop|desantis|trump|biden|'
    r'lawsuit|lawsuits|sued|indicted|arrested|arrest|'
    r'shooting(?!\s+(?:stars?|percentage|guard|range|gallery|clinic|sports?))|homicide|murder(?!\s+mystery)|'
    r'city council vote|county commission vote|immigration|deportation|abortion)\b',
    re.IGNORECASE,
)


def is_political(text):
    """True if text contains an election, ballot, candidate, lawsuit or crime term (narrow)."""
    return bool(text) and bool(_POLITICAL.search(text))


def political_terms(text):
    """The matched terms, for a log line or a repair instruction."""
    return sorted({m.group(0).lower() for m in _POLITICAL.finditer(text or '')})


def clean(text):
    """Outside text as one line; '' if it is missing, null or not text."""
    if not isinstance(text, str):
        return ''
    return re.sub(r'\s+', ' ', text).strip()


# Any part of a source's reply can be null or missing. These three keep one bad record
# from raising an error that throws away everything else the source sent.
def as_dict(value):
    return value if isinstance(value, dict) else {}


def dicts(value):
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def first_dict(value):
    return (dicts(value) or [{}])[0]
