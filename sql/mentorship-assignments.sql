-- Mentorship assignments (Nathan, 3 Dec 2026): pick, assign, complete.
-- A mentor picks something from the Topic bank (an audio from
-- mentorship_media, or a task / reflection written there and then) and
-- assigns it to one mentee. The mentee sees it on /learn/mentorship/, does
-- it and marks it done (with an optional note). Their done work builds up
-- as their activity portfolio; mentors see assigned vs done on
-- /portal/mentorship/. A follow-on piece (e.g. a task after a podcast)
-- points at the piece it follows with follows_id.
--
-- Replaces the week-based audio from sql/mentorship-media.sql: audio is no
-- longer given to a week; a mentee can only open audio assigned to them.

create table if not exists public.mentorship_assignments (
  id uuid primary key default gen_random_uuid(),
  mentorship_id uuid not null references public.learn_mentorships(id) on delete cascade,
  topic text not null,
  kind text not null check (kind in
    ('Case study','Video lecture','Slide lecture','Article','Podcast','Activity','Reflection report','Observation check sheet')),
  title text not null,
  instructions text,
  media_id uuid references public.mentorship_media(id) on delete set null,
  follows_id uuid references public.mentorship_assignments(id) on delete set null,
  assigned_by uuid references public.staff(id),
  assigned_at timestamptz not null default now(),
  completed_at timestamptz,
  mentee_response text,
  mentor_comment text,
  mentor_comment_at timestamptz
);
create index if not exists mentorship_assignments_mentorship on public.mentorship_assignments(mentorship_id);
create index if not exists mentorship_assignments_media on public.mentorship_assignments(media_id);

alter table public.mentorship_assignments enable row level security;

drop policy if exists "staff manage assignments" on public.mentorship_assignments;
create policy "staff manage assignments" on public.mentorship_assignments
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "mentee reads own assignments" on public.mentorship_assignments;
create policy "mentee reads own assignments" on public.mentorship_assignments
  for select to authenticated using (public.learn_my_mentorship(mentorship_id));
drop policy if exists "mentee completes own assignments" on public.mentorship_assignments;
create policy "mentee completes own assignments" on public.mentorship_assignments
  for update to authenticated using (public.learn_my_mentorship(mentorship_id))
  with check (public.learn_my_mentorship(mentorship_id));

-- A mentee may only change completed_at and mentee_response.
create or replace function public.mentorship_assignment_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_staff() then return new; end if;
  if (new.mentorship_id, new.topic, new.kind, new.title, new.instructions, new.media_id, new.follows_id,
      new.assigned_by, new.assigned_at, new.mentor_comment, new.mentor_comment_at)
     is distinct from
     (old.mentorship_id, old.topic, old.kind, old.title, old.instructions, old.media_id, old.follows_id,
      old.assigned_by, old.assigned_at, old.mentor_comment, old.mentor_comment_at) then
    raise exception 'Only your answer and "done" can be changed.';
  end if;
  return new;
end $$;
drop trigger if exists mentorship_assignment_guard on public.mentorship_assignments;
create trigger mentorship_assignment_guard before update on public.mentorship_assignments
  for each row execute function public.mentorship_assignment_guard();

grant select, insert, update, delete on public.mentorship_assignments to authenticated;
revoke all on public.mentorship_assignments from anon;

-- Audio: a mentee sees a mentorship_media row, and can open its file, only
-- when it is assigned to them.
create or replace function public.learn_media_assigned_to_me(mid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from mentorship_assignments a
                 where a.media_id = mid and public.learn_my_mentorship(a.mentorship_id));
$$;
revoke all on function public.learn_media_assigned_to_me(uuid) from public, anon;
grant execute on function public.learn_media_assigned_to_me(uuid) to authenticated;

drop policy if exists "mentees read given mentorship media" on public.mentorship_media;
drop policy if exists "mentees read assigned mentorship media" on public.mentorship_media;
create policy "mentees read assigned mentorship media" on public.mentorship_media
  for select to authenticated using (public.learn_media_assigned_to_me(id));

drop policy if exists "mentees read given mentorship media files" on storage.objects;
drop policy if exists "mentees read assigned mentorship media files" on storage.objects;
create policy "mentees read assigned mentorship media files" on storage.objects
  for select to authenticated using (bucket_id = 'mentorship-media'
    and exists (select 1 from public.mentorship_media mm
                where mm.path = storage.objects.name and public.learn_media_assigned_to_me(mm.id)));

-- Audio is no longer tied to a week.
update public.mentorship_media set week = null where week is not null;
