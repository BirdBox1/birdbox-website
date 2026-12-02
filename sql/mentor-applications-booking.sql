-- BirdBox Mentorship: mentor accepts, mentee books and pays (Nathan, 2 Dec 2026).
-- Applied 2 Dec 2026 with Nathan's yes. New columns only; both tables stay
-- locked (RLS on, no policies, no browser rights). See netlify/lib/mentorship-flow.mjs.

alter table public.mentor_applications
  add column if not exists allocated_at timestamptz,        -- when an admin allocated the mentor (48-hour reminder)
  add column if not exists mentor_replied_at timestamptz,   -- when the mentor accepted or said they can't (3-day booking nudge)
  add column if not exists mentor_reply_note text,          -- "Name: reason" when the mentor couldn't take them
  add column if not exists booking_id uuid references public.mentor_bookings(id) on delete set null,  -- the discovery call
  add column if not exists payment_intent_id text,          -- the €150 payment, for receipts and refunds
  add column if not exists reminded_at timestamptz;         -- last reminder sent, so none is sent twice

alter table public.mentor_bookings
  add column if not exists application_id uuid references public.mentor_applications(id) on delete set null;
create index if not exists mentor_bookings_application on public.mentor_bookings (application_id);
