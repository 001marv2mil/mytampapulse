#!/usr/bin/env python3
"""Tampa Pulse weekly newsletter writer.

Runs Wednesday night from the "Generate Weekly Newsletter" GitHub workflow (cd automation; python generate_newsletter.py).

  1. Work out the issue week from the calendar (the next Thursday through the following Wednesday, Tampa time).
  2. Gather real data: Ticketmaster, venue and tourism event data, local feeds, the National Weather Service
     forecast, NOAA water readings, the Lightning schedule (nl_sources.py, weather.py).
  3. Research and write the issue with Claude (llm_writer.py): web search turns leads into verified facts,
     then the issue is written in the style of the owner's best past issues.
  4. Check the issue (issue_gates.py): the website's rules, ten substance gates, dates, template phrases,
     politics, and that every address and price came from the research.
  5. Write draft-YYYY-MM-DD.md to $NEWSLETTER_OUTPUT_DIR. The next workflow step hands it to the website.

If anything stops the issue from meeting the standard this exits with an error and writes NO draft, so a thin
or wrong issue can never reach HQ. Nothing is emailed or published here: the draft waits for approval in HQ.

The Actions log is public. This program prints counts and problem lists only: never the draft, the research
notes or any key.

Environment
  ANTHROPIC_API_KEY        required (GitHub Actions secret)
  TICKETMASTER_API_KEY     optional, adds concerts, sports and shows with time, address and price
  NEWSLETTER_OUTPUT_DIR    where the draft goes (default ./drafts)
  NEWSLETTER_MODEL         default claude-opus-5-5
  NEWSLETTER_ISSUE_DATE    YYYY-MM-DD, for tests only: start the week on this date instead of the next Thursday
  NEWSLETTER_DATA_ONLY=1   gather and report on the data, write nothing, call no model
"""

import json
import os
import sys
import time
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import issue_calendar          # noqa: E402
import llm_writer              # noqa: E402
import nl_sources              # noqa: E402
import weather as wx           # noqa: E402

try:                            # a local .env is optional; the workflow passes secrets as environment variables
    from dotenv import load_dotenv
    load_dotenv(HERE / '.env')
except ImportError:
    pass

TOTAL_SECONDS = 38 * 60         # stop starting repair passes after this; the workflow limit is longer


def plan_for_run():
    today = wx.tampa_today()
    override = os.environ.get('NEWSLETTER_ISSUE_DATE', '').strip()
    start = date.fromisoformat(override) if override else None
    return issue_calendar.plan_issue(today, start=start)


def main():
    started = time.time()
    print('=' * 60)
    print('Tampa Pulse weekly writer')
    plan = plan_for_run()
    print(f"Issue date {plan['issue_date']}  ({plan['range_text']})")
    print('=' * 60)

    print('\n-- GATHERING DATA --')
    try:
        bundle, status = nl_sources.gather(plan)
    except Exception as e:      # gather() guards each source; this is the last line of defence
        print(f'\nSTOP: gathering the data failed ({type(e).__name__}). No draft was written.')
        return 1
    for name, st in status.items():
        print(f"  {'ok  ' if st['ok'] else 'DOWN'} {name}: {st['count']} {st['note']}")
    print(f"  data bundle: {nl_sources.bundle_size(bundle):,} characters, {len(bundle['events'])} events, "
          f"{len(bundle['weekly_event_lists'])} weekly lists, {len(bundle['news_leads'])} leads")

    real_days = [r for r in bundle['weather'] if nl_sources.is_real_day(r)]
    if len(real_days) < 7:
        print(f'\nSTOP: the National Weather Service forecast has real numbers for {len(real_days)} of the 7 days. '
              'The weather table is never invented. A run on Wednesday night or Thursday morning, or a manual run '
              'with the issue_date box filled in, sees the whole week.')
        return 2

    if os.environ.get('NEWSLETTER_DATA_ONLY') == '1':
        print('\nNEWSLETTER_DATA_ONLY=1: stopping before the writer.')
        return 0

    print('\n-- RESEARCH AND WRITING --')
    try:
        md, report, usage = llm_writer.produce_issue(plan, bundle, deadline=started + TOTAL_SECONDS)
    except llm_writer.WriterError as e:
        print(f'\nSTOP: {e}')
        return 1
    except Exception as e:      # a network or API failure: say what kind, never print request details
        print(f'\nSTOP: {type(e).__name__} while writing the issue: {str(e)[:300]}')
        return 1

    out_dir = Path(os.environ.get('NEWSLETTER_OUTPUT_DIR') or HERE / 'drafts')
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"draft-{plan['issue_date']}.md"
    path.write_bytes(md.encode('utf-8'))           # UTF-8, no byte-order mark, LF line endings
    m = report.metrics
    print(f"\nDraft ready: {path.name}  {m['words']} words, {m['gates_passed']} of 10 gates, "
          f"{m['street_addresses']} addresses, {m['named_venues']} named places, {m['images']} pictures")
    print('Nothing is emailed or published until the draft is approved in HQ.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
