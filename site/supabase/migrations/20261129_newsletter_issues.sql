-- Newsletter drafts and published issues. Paste into the Supabase SQL Editor and
-- press Run once, before the website that uses it goes live.
-- The last statement is a check: it must return no rows.

-- SQL 1
create table if not exists newsletter_issues (
  issue_number integer primary key check (issue_number >= 49),
  issue_date date not null unique,
  markdown text not null,
  published_markdown text,
  status text not null default 'draft' check (status in ('draft','sending','sent')),
  published_at timestamptz,
  sent_at timestamptz,
  approved_hash text,
  approved_by text,
  send_lock_until timestamptz not null default 'epoch',
  send_lock_token text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- SQL 2
-- Row level security with no policies: only the service role key can read or write.
alter table newsletter_issues enable row level security;

-- New tables are not opened to the server key automatically any more, so without
-- this line the website gets "permission denied". Nothing for anyone else.
grant select, insert, update on table public.newsletter_issues to service_role;

-- The website removes the record of an email the mail service refused, so that
-- person is tried again. Nothing deleted from this table before. Harmless if the
-- server key can already do all three.
grant select, insert, delete on table public.newsletter_sends to service_role;

-- One record per person per issue, so nobody is emailed the same issue twice.
create unique index if not exists newsletter_sends_once_49
  on newsletter_sends (issue_number, subscriber_id)
  where issue_number >= 49;

-- Must return no rows.
select issue_number, count(*) from newsletter_sends where issue_number >= 49 group by 1;
