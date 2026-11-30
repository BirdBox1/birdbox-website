-- Health check (Nathan, 30 Nov 2026): what the hourly check reads about
-- the database's own background work. The site's code cannot see the
-- cron or net schemas, so this one read-only function reports them.
--
--   failed_runs   database jobs (drip emails, weekly digests, trial
--                 endings, WhatsApp) that failed in the last 70 minutes
--   stale_jobs    active jobs whose last good run is older than their
--                 schedule allows (daily: 26 hours, others: 2 hours)
--   failed_calls  web calls the database made (Brevo lists and the like)
--                 that failed in the last 70 minutes
--
-- Staff only: the service role runs it; nobody else can.

create or replace function public.health_background()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'failed_runs', coalesce((
      select jsonb_agg(jsonb_build_object('job', j.jobname, 'at', d.start_time, 'message', left(d.return_message, 300)))
      from cron.job_run_details d join cron.job j on j.jobid = d.jobid
      where d.start_time > now() - interval '70 minutes' and d.status not in ('succeeded', 'running', 'starting')
    ), '[]'::jsonb),
    'stale_jobs', coalesce((
      select jsonb_agg(jsonb_build_object('job', j.jobname, 'schedule', j.schedule, 'last_ok', last.ok))
      from cron.job j
      left join lateral (
        select max(d.end_time) ok from cron.job_run_details d
        where d.jobid = j.jobid and d.status = 'succeeded'
      ) last on true
      where j.active
        and coalesce(last.ok, 'epoch'::timestamptz) < now() - case
          when j.schedule ~ '^\S+ \S+ \* \* \*$' and j.schedule !~ '^\S+ \*' then interval '26 hours'
          when j.schedule ~ '^\S+ \S+ \* \* \S+$' and j.schedule !~ '\* \* \*$' then interval '8 days'
          else interval '2 hours' end
    ), '[]'::jsonb),
    'failed_calls', coalesce((
      select jsonb_agg(jsonb_build_object('status', r.status_code, 'error', left(coalesce(r.error_msg, r.content::text), 300), 'at', r.created))
      from net._http_response r
      where r.created > now() - interval '70 minutes'
        and (r.status_code is null or r.status_code >= 400)
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.health_background() from public, anon, authenticated;
grant execute on function public.health_background() to service_role;
