-- Server function errors (Nathan, 30 Nov 2026). Every function in
-- netlify/functions/ is wrapped in watch() (netlify/lib/watch.mjs): a crash
-- or a server error (500+) adds a row here. The hourly health check emails
-- info@ the last hour's rows. Staff only: the service role writes and reads.

create table if not exists public.function_errors (
  id      bigint generated always as identity primary key,
  fn      text not null,          -- which function
  status  int,                    -- the answer it gave; null = it crashed
  message text,                   -- the error, cut short
  path    text,                   -- the address, never the query
  method  text,
  at      timestamptz not null default now()
);
create index if not exists function_errors_at on public.function_errors (at);

alter table public.function_errors enable row level security;
revoke all on public.function_errors from anon, authenticated;
