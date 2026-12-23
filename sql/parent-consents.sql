-- Parent or guardian consent for a participant under 18 (Nathan, 23 Dec 2026).
--
-- The participant agreement (section 2.7) says anyone under 18 may only
-- attend with the written agreement of a parent or guardian, who accepts
-- the agreement on their behalf. Until now there was nowhere to collect
-- that. Staff copy the link /parent-consent/?r=<registration id> from the
-- portal and send it to the parent; the parent fills it in and signs.
--
-- Written only by netlify/functions/parent-consent.mjs (service role).
-- Read in the portal by the same people who can see the registration.
-- Health notes are health data: shown only to the course's staff and
-- deleted with the rest of the row 12 months after the course.

create table if not exists public.parent_consents (
  id               uuid primary key default gen_random_uuid(),
  registration_id  uuid references public.registrations(id) on delete set null,
  course_id        uuid references public.courses(id) on delete set null,
  version          text not null,
  child_name       text not null,
  child_dob        date not null,
  parent_name      text not null,
  relationship     text not null,
  parent_email     text not null,
  parent_phone     text not null,
  emergency_name   text,
  emergency_phone  text,
  health_notes     text,
  media_consent    boolean not null default false,
  signature_png    text not null,
  signed_at        timestamptz not null default now(),
  ip_address       text,
  user_agent       text
);

create index if not exists parent_consents_registration_idx on public.parent_consents (registration_id);
create index if not exists parent_consents_course_idx on public.parent_consents (course_id);

alter table public.parent_consents enable row level security;

drop policy if exists parent_consents_read on public.parent_consents;
create policy parent_consents_read on public.parent_consents
  for select using (can_see_course(course_id));

drop policy if exists parent_consents_admin on public.parent_consents;
create policy parent_consents_admin on public.parent_consents
  for all using (is_admin()) with check (is_admin());
