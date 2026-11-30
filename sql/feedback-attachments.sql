-- Attachments on seminar feedback emails (Mel, 23 Nov 2026):
-- the group photo for everyone on a course, or a file for one person.
-- registration_id null = goes to everyone on the course.
-- Files live in the private bucket feedback-attachments under
-- <course_id>/<all|registration_id>/<random>-<file name>.

create table if not exists public.feedback_attachments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  registration_id uuid references public.registrations(id) on delete cascade,
  path text not null unique,
  file_name text not null,
  mime_type text,
  size_bytes integer,
  added_by uuid references public.staff(id),
  created_at timestamptz not null default now()
);
create index if not exists feedback_attachments_course on public.feedback_attachments(course_id);

alter table public.feedback_attachments enable row level security;

-- Same people as the feedback page: the course's lead coach, and admins.
-- Takes text so a folder name that is not a course id is simply
-- "no", never a cast error on someone else's bucket.
create or replace function public.can_run_feedback(cid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from course_staff cs
                 where cs.course_id::text = cid and cs.staff_id = auth.uid() and cs.role = 'lead_coach')
      or exists (select 1 from staff s where s.id = auth.uid() and s.role = 'admin' and s.active);
$$;
revoke all on function public.can_run_feedback(text) from public, anon;
grant execute on function public.can_run_feedback(text) to authenticated;

drop policy if exists "feedback leads read attachments" on public.feedback_attachments;
create policy "feedback leads read attachments" on public.feedback_attachments
  for select to authenticated using (public.can_run_feedback(course_id::text));
drop policy if exists "feedback leads add attachments" on public.feedback_attachments;
create policy "feedback leads add attachments" on public.feedback_attachments
  for insert to authenticated with check (public.can_run_feedback(course_id::text) and added_by = auth.uid());
drop policy if exists "feedback leads remove attachments" on public.feedback_attachments;
create policy "feedback leads remove attachments" on public.feedback_attachments
  for delete to authenticated using (public.can_run_feedback(course_id::text));

grant select, insert, delete on public.feedback_attachments to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('feedback-attachments', 'feedback-attachments', false, 10485760)
on conflict (id) do nothing;

drop policy if exists "feedback leads read attachment files" on storage.objects;
create policy "feedback leads read attachment files" on storage.objects
  for select to authenticated using (bucket_id = 'feedback-attachments'
    and public.can_run_feedback((storage.foldername(name))[1]));
drop policy if exists "feedback leads upload attachment files" on storage.objects;
create policy "feedback leads upload attachment files" on storage.objects
  for insert to authenticated with check (bucket_id = 'feedback-attachments'
    and public.can_run_feedback((storage.foldername(name))[1]));
drop policy if exists "feedback leads delete attachment files" on storage.objects;
create policy "feedback leads delete attachment files" on storage.objects
  for delete to authenticated using (bucket_id = 'feedback-attachments'
    and public.can_run_feedback((storage.foldername(name))[1]));
