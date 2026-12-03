-- Mentorship media (Nathan, 3 Dec 2026): audio (and later other media) made
-- for a topic in the Mentorship Topic Bank, optionally given to a mentorship
-- week. Staff add them in the mentor portal's Topic bank; mentees with an
-- active mentorship play them on /learn/mentorship/.
-- Files live in the private bucket mentorship-media under <media>/<random>.<ext>.

create table if not exists public.mentorship_media (
  id uuid primary key default gen_random_uuid(),
  topic text not null,            -- topic name exactly as in the Topic Bank
  media text not null default 'Podcast' check (media in
    ('Case study','Video lecture','Slide lecture','Article','Podcast','Activity','Reflection report','Observation check sheet')),
  title text not null,
  week integer check (week between 1 and 104),   -- null = in the bank, not given to a week yet
  path text not null unique,
  mime_type text,
  size_bytes bigint,
  duration_s integer,
  added_by uuid references public.staff(id),
  created_at timestamptz not null default now()
);
create index if not exists mentorship_media_topic on public.mentorship_media(topic);
create index if not exists mentorship_media_week on public.mentorship_media(week);

alter table public.mentorship_media enable row level security;

-- Someone with an active mentorship on their login email (same rule as
-- learn_mentorships "mentee reads own").
create or replace function public.learn_is_mentee() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from learn_mentorships m
                 where m.status = 'active'
                   and lower(m.email) = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;
revoke all on function public.learn_is_mentee() from public, anon;
grant execute on function public.learn_is_mentee() to authenticated;

drop policy if exists "staff manage mentorship media" on public.mentorship_media;
create policy "staff manage mentorship media" on public.mentorship_media
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "mentees read given mentorship media" on public.mentorship_media;
create policy "mentees read given mentorship media" on public.mentorship_media
  for select to authenticated using (week is not null and public.learn_is_mentee());

grant select, insert, update, delete on public.mentorship_media to authenticated;
revoke all on public.mentorship_media from anon;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mentorship-media', 'mentorship-media', false, 104857600,
        array['audio/mpeg','audio/mp4','audio/x-m4a','audio/aac','audio/wav','audio/x-wav','audio/wave'])
on conflict (id) do nothing;

drop policy if exists "staff read mentorship media files" on storage.objects;
create policy "staff read mentorship media files" on storage.objects
  for select to authenticated using (bucket_id = 'mentorship-media' and public.is_staff());
drop policy if exists "staff upload mentorship media files" on storage.objects;
create policy "staff upload mentorship media files" on storage.objects
  for insert to authenticated with check (bucket_id = 'mentorship-media' and public.is_staff());
drop policy if exists "staff delete mentorship media files" on storage.objects;
create policy "staff delete mentorship media files" on storage.objects
  for delete to authenticated using (bucket_id = 'mentorship-media' and public.is_staff());
-- Mentees may only open files that have been given to a week.
drop policy if exists "mentees read given mentorship media files" on storage.objects;
create policy "mentees read given mentorship media files" on storage.objects
  for select to authenticated using (bucket_id = 'mentorship-media' and public.learn_is_mentee()
    and exists (select 1 from public.mentorship_media mm where mm.path = storage.objects.name and mm.week is not null));
