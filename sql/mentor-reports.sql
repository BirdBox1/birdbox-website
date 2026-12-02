-- BirdBox Mentorship Discovery Reports + subscriptions (Nathan, 3 Dec 2026).
-- Applied 3 Dec 2026 with Nathan's yes. Locked like the other mentor tables.
create table if not exists public.mentor_reports (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.mentor_applications(id) on delete cascade,
  booking_id uuid references public.mentor_bookings(id) on delete set null,
  mentor_id uuid references public.staff(id),
  status text not null default 'drafting' check (status in ('drafting','draft','sent','failed')),
  draft jsonb,              -- what Claude drafted from the transcript
  body jsonb,               -- what the mentor edited / sent
  outcome text check (outcome in ('offer','not_a_fit')),
  sent_at timestamptz,
  sent_by uuid references public.staff(id),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists mentor_reports_one_per_application on public.mentor_reports (application_id);
alter table public.mentor_reports enable row level security;
revoke all on public.mentor_reports from anon, authenticated;
alter table public.mentor_applications
  add column if not exists stripe_subscription_id text,
  add column if not exists enrolled_at timestamptz;
