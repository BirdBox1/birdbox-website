-- Mentorship activities, journal style (Nathan, 3 Dec 2026).
--
-- mentorship_activities: saved activities in the Topic bank, so a mentor
--   assigns one in a click. steps = [{key, title, prompt, upload}] in order.
-- mentorship_assignments gets:
--   activity_id  which saved activity it came from
--   steps        a copy of the steps at the time it was assigned (editing the
--                saved activity later never changes work already given)
--   answers      the mentee's answer per step key, saved as they type;
--                "<key>__file" holds the path of a clip they uploaded
--   mentor_note  the personal note from the mentor at the top of the card
-- mentorship-uploads: private bucket for mentees' class clips, in
--   <mentorship_id>/<random>.<ext>. The mentee and staff can open them.

create table if not exists public.mentorship_activities (
  id uuid primary key default gen_random_uuid(),
  topic text not null,
  kind text not null default 'Activity' check (kind in
    ('Case study','Video lecture','Slide lecture','Article','Podcast','Activity','Reflection report','Observation check sheet')),
  title text not null,
  intro text,
  steps jsonb not null default '[]'::jsonb,
  follows_media_id uuid references public.mentorship_media(id) on delete set null,
  created_by uuid references public.staff(id),
  created_at timestamptz not null default now()
);
create index if not exists mentorship_activities_topic on public.mentorship_activities(topic);
alter table public.mentorship_activities enable row level security;
drop policy if exists "staff manage activities" on public.mentorship_activities;
create policy "staff manage activities" on public.mentorship_activities
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant select, insert, update, delete on public.mentorship_activities to authenticated;
revoke all on public.mentorship_activities from anon;

alter table public.mentorship_assignments
  add column if not exists activity_id uuid references public.mentorship_activities(id) on delete set null,
  add column if not exists steps jsonb,
  add column if not exists answers jsonb not null default '{}'::jsonb,
  add column if not exists mentor_note text;

-- A mentee may change only their answers, their response and "done".
create or replace function public.mentorship_assignment_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_staff() then return new; end if;
  if (new.mentorship_id, new.topic, new.kind, new.title, new.instructions, new.media_id, new.follows_id,
      new.assigned_by, new.assigned_at, new.mentor_comment, new.mentor_comment_at,
      new.activity_id, new.steps, new.mentor_note)
     is distinct from
     (old.mentorship_id, old.topic, old.kind, old.title, old.instructions, old.media_id, old.follows_id,
      old.assigned_by, old.assigned_at, old.mentor_comment, old.mentor_comment_at,
      old.activity_id, old.steps, old.mentor_note) then
    raise exception 'Only your answers and "done" can be changed.';
  end if;
  return new;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mentorship-uploads', 'mentorship-uploads', false, 524288000,
        array['video/mp4','video/quicktime','video/webm','audio/mpeg','audio/mp4','audio/x-m4a','image/jpeg','image/png','application/pdf'])
on conflict (id) do nothing;

-- Takes text so a folder name that isn't a mentorship id is simply "no",
-- never a cast error on another bucket's files.
create or replace function public.learn_my_mentorship_folder(folder text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from learn_mentorships
    where id::text = folder and lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;
revoke all on function public.learn_my_mentorship_folder(text) from public, anon;
grant execute on function public.learn_my_mentorship_folder(text) to authenticated;

drop policy if exists "mentee uploads own clips" on storage.objects;
create policy "mentee uploads own clips" on storage.objects
  for insert to authenticated with check (bucket_id = 'mentorship-uploads'
    and public.learn_my_mentorship_folder((storage.foldername(name))[1]));
drop policy if exists "mentee and staff read clips" on storage.objects;
create policy "mentee and staff read clips" on storage.objects
  for select to authenticated using (bucket_id = 'mentorship-uploads'
    and (public.is_staff() or public.learn_my_mentorship_folder((storage.foldername(name))[1])));
drop policy if exists "mentee removes own clips" on storage.objects;
create policy "mentee removes own clips" on storage.objects
  for delete to authenticated using (bucket_id = 'mentorship-uploads'
    and public.learn_my_mentorship_folder((storage.foldername(name))[1]));
