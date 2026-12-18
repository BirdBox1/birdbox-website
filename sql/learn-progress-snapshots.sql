-- Backup of learner progress before a course version goes live.
-- APPLIED to the live DB 18 Dec 2026 (TGC L1 go-live). Admin read only;
-- rows are never updated, each snapshot has its own label.
-- Snapshots taken: 'tgc-l1-before-golive-1 (18 Dec 2026)' (all 4 TGC L1
-- courses) and 'tgc-l1-before-golive-2 FINAL (19 Dec 2026)' (tgc-l1-en,
-- taken just before the switch to version e91ae81d).
create table if not exists public.learn_progress_snapshots (
  id bigint generated always as identity primary key,
  label text not null,
  taken_at timestamptz not null default now(),
  course_id uuid not null,
  course_slug text not null,
  email text not null,
  user_id uuid,
  attempt_id uuid,
  version_id uuid,
  stage text not null,               -- passed | completed_before | in_progress | not_started
  location_lesson_id text,           -- lesson open last (from cmi.location)
  completion_status text,
  success_status text,
  score_scaled numeric,
  completed_at timestamptz,
  attempt_updated_at timestamptz,
  lw_completed_at timestamptz,
  has_certificate boolean not null default false,
  cmi jsonb                          -- full saved SCORM data, untouched
);
create index if not exists learn_progress_snapshots_label on public.learn_progress_snapshots(label, course_slug);
alter table public.learn_progress_snapshots enable row level security;
create policy learn_progress_snapshots_admin_read on public.learn_progress_snapshots for select using (learn_is_admin());
revoke all on public.learn_progress_snapshots from anon, authenticated;
grant select on public.learn_progress_snapshots to authenticated;
