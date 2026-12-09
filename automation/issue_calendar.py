"""Which seven days an issue covers, and every date label the writer needs, computed from the calendar.

The old template computed the start with "(3 - weekday) % 7 + 1" in server (UTC) time, which landed on a
Friday while the closing said "See you next Thursday", and it printed "July 31th". This module is the one
place dates are made. Weekdays and ordinals are never typed by a person or a model.

An issue is dated a THURSDAY and covers Thursday to the next Wednesday. The Wednesday-night run dates the
issue tomorrow; a run on Thursday itself dates it today. The website accepts an issue date from yesterday
to ten days ahead.
"""

from datetime import date, timedelta

MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
          'September', 'October', 'November', 'December']
WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
THURSDAY = 3


def ordinal_suffix(n):
    """1st 2nd 3rd 4th ... 11th 12th 13th ... 21st 22nd 23rd ... 31st. Never zero padded."""
    if 11 <= n % 100 <= 13:
        return 'th'
    return {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')


def with_ordinal(d):
    return f'{MONTHS[d.month - 1]} {d.day}{ordinal_suffix(d.day)}'


def range_text(start, end):
    """'June 25th to July 1st, 2026' (the month is repeated on both ends, as in the hand-written issues)."""
    return f'{with_ordinal(start)} to {with_ordinal(end)}, {end.year}'


def issue_date_for(today):
    """The Thursday this issue starts on, from Tampa's date today.

    Wednesday night (the scheduled run) gives tomorrow. A run that slips past midnight, or the backup run in
    summer time (00:17 Thursday in Tampa), or a manual run on Thursday, gives today, so every run that is
    meant for the same week lands on the same week. Friday to Tuesday give the coming Thursday."""
    return today + timedelta(days=(THURSDAY - today.weekday()) % 7)


def plan_issue(today, start=None):
    """Everything about the week that code (not the model) decides. `today` is Tampa's date.
    `start` is only for tests and manual runs; the weekly run leaves it out and gets the next Thursday."""
    start = start or issue_date_for(today)
    end = start + timedelta(days=6)
    days = []
    for i in range(7):
        d = start + timedelta(days=i)
        days.append({
            'date': d.isoformat(),
            'weekday': WEEKDAYS[d.weekday()],
            'short': WEEKDAYS[d.weekday()][:3],
            'label': f'{WEEKDAYS[d.weekday()]} {MONTHS[d.month - 1]} {d.day}',
            'ordinal_label': with_ordinal(d),
        })
    return {
        'today': today.isoformat(),
        'issue_date': start.isoformat(),
        'start': start,
        'end': end,
        'year': start.year,
        'range_text': range_text(start, end),
        'days': days,
        'next_issue_date': (start + timedelta(days=7)).isoformat(),
    }


def weekday_of(d):
    return WEEKDAYS[d.weekday()]
