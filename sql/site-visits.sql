-- Our own visitor counter (Nathan, 18 Dec 2026).
--
-- Counts pages opened on the public website, per language and country,
-- so we can see whether anyone uses the translated sites. Only admins see
-- the figures, at /portal/visits/.
--
-- No cookies and nothing stored on the visitor's device, so no consent
-- banner is needed. Nothing personal is kept: no IP address, no name, no
-- email. "Visitor" is a one-way code made from the address, the browser
-- and a secret that changes every day and is then thrown away, so the
-- same person counts once a day and can never be traced back or followed
-- from one day to the next.
--
-- Written only by netlify/functions/visit.mjs (service role). Read only by
-- netlify/functions/visits-report.mjs (service role, admins only). RLS is
-- on with no policies, so nobody else can read or write either table.

create table if not exists public.site_visits (
  id        bigserial primary key,
  at        timestamptz not null default now(),
  path      text not null,          -- address without the language part or anything after "?"
  lang      text not null,          -- en, de, ja, fr, it, es, pt, pl, ko ...
  country   text,                   -- two letters, from Netlify; null if unknown
  referrer  text,                   -- the other website's name only (e.g. google.com); null for our own pages
  visitor   text not null,          -- daily one-way code, see above
  mobile    boolean not null default false
);
create index if not exists site_visits_at on public.site_visits (at);
alter table public.site_visits enable row level security;
revoke all on public.site_visits from anon, authenticated;
grant all on public.site_visits to service_role;
grant usage on sequence public.site_visits_id_seq to service_role;

create table if not exists public.site_visit_salts (
  day  date primary key,
  salt text not null
);
alter table public.site_visit_salts enable row level security;
revoke all on public.site_visit_salts from anon, authenticated;
grant all on public.site_visit_salts to service_role;

-- Today's secret. Made on the first visit of the day (UTC); yesterday's
-- and older are deleted at the same moment.
create or replace function public.site_visit_salt()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare s text;
begin
  select salt into s from site_visit_salts where day = current_date;
  if s is null then
    insert into site_visit_salts (day, salt)
      values (current_date, encode(extensions.gen_random_bytes(32), 'hex'))
      on conflict (day) do nothing;
    delete from site_visit_salts where day < current_date;
    select salt into s from site_visit_salts where day = current_date;
  end if;
  return s;
end $$;
revoke all on function public.site_visit_salt() from public, anon, authenticated;
grant execute on function public.site_visit_salt() to service_role;

-- Everything the portal page shows, in one call. p_from / p_to are the
-- period; weeks start on Monday.
create or replace function public.site_visits_summary(p_from timestamptz, p_to timestamptz)
returns json
language sql
security definer
set search_path = public
as $$
  with v as (
    select * from site_visits where at >= p_from and at < p_to
  )
  select json_build_object(
    'totals', (select json_build_object(
        'views', count(*),
        'visitors', count(distinct (visitor, (at at time zone 'UTC')::date))) from v),
    'languages', (select coalesce(json_agg(x order by x.views desc), '[]') from (
        select lang, count(*) as views,
               count(distinct (visitor, (at at time zone 'UTC')::date)) as visitors,
               max(at) as last_seen
        from v group by lang) x),
    'weeks', (select coalesce(json_agg(x order by x.week, x.lang), '[]') from (
        select (date_trunc('week', at at time zone 'UTC'))::date as week, lang,
               count(*) as views,
               count(distinct (visitor, (at at time zone 'UTC')::date)) as visitors
        from v group by 1, 2) x),
    'days', (select coalesce(json_agg(x order by x.day), '[]') from (
        select (at at time zone 'UTC')::date as day, count(*) as views,
               count(distinct visitor) as visitors
        from v group by 1) x),
    'pages', (select coalesce(json_agg(x order by x.views desc), '[]') from (
        select path, lang, count(*) as views from v
        group by path, lang order by count(*) desc limit 40) x),
    'countries', (select coalesce(json_agg(x order by x.visitors desc), '[]') from (
        select coalesce(country, '??') as country, lang, count(*) as views,
               count(distinct (visitor, (at at time zone 'UTC')::date)) as visitors
        from v group by 1, 2) x),
    'referrers', (select coalesce(json_agg(x order by x.views desc), '[]') from (
        select referrer, count(*) as views from v
        where referrer is not null group by referrer order by count(*) desc limit 15) x),
    'mobile', (select count(*) from v where mobile)
  );
$$;
revoke all on function public.site_visits_summary(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.site_visits_summary(timestamptz, timestamptz) to service_role;
