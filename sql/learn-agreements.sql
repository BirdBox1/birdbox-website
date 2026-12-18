-- 18 Dec 2026: course material agreement in BirdBox Learn.
-- The first time a learner opens any course they agree to the course
-- material terms (agreements page section 1.9). One row per account per
-- version; a new version asks again. Learners add and read only their own
-- row; admins can read all. Applied to the live database 18 Dec 2026.
create table if not exists public.learn_agreements (
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  version   text not null,
  agreed_at timestamptz not null default now(),
  primary key (user_id, version)
);
alter table public.learn_agreements enable row level security;
drop policy if exists learn_agreements_read on public.learn_agreements;
create policy learn_agreements_read on public.learn_agreements for select
  using (user_id = auth.uid() or learn_is_admin());
drop policy if exists learn_agreements_add on public.learn_agreements;
create policy learn_agreements_add on public.learn_agreements for insert
  with check (user_id = auth.uid() and agreed_at > now() - interval '5 minutes');
revoke all on public.learn_agreements from anon;
grant select, insert on public.learn_agreements to authenticated;
