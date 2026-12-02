-- Stripe's fee on each seminar payment, so the admin course cards can
-- show money after VAT and fees (Nathan, 2 Dec 2026).
-- One row per Stripe thing we hold an id for (checkout session,
-- payment intent or invoice). Filled by netlify/functions/course-fees.mjs
-- the first time a card needs it; a fee never changes once charged.
-- Amounts are in the currency the person paid in (the course's),
-- converted back from what Stripe settled in.

create table if not exists public.course_stripe_fees (
  ref text primary key,              -- cs_…, pi_… or in_…
  course_id uuid not null references public.courses(id) on delete cascade,
  payment_intent text,               -- to spot the same payment reached two ways
  currency text,
  gross_cents integer not null default 0,
  fee_cents integer not null default 0,
  found boolean not null default true, -- false: Stripe had no charge for it
  looked_up_at timestamptz not null default now()
);
create index if not exists course_stripe_fees_course on public.course_stripe_fees(course_id);

alter table public.course_stripe_fees enable row level security;

drop policy if exists "admins read stripe fees" on public.course_stripe_fees;
create policy "admins read stripe fees" on public.course_stripe_fees
  for select to authenticated using (
    exists (select 1 from staff s where s.id = auth.uid() and s.role = 'admin' and s.active));

grant select on public.course_stripe_fees to authenticated;
