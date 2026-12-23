-- Learner tees bought with a seminar or online course (Nathan, 23 Dec 2026).
-- One row per tee paid for at checkout. The buyer chooses the size and gives
-- the address in BirdBox Learn, and the order then goes to Printful. The
-- money here is never in registrations, payments or online_sales as well.
--
-- Only the website's server reads or writes this (no policies; anon and
-- logged-in users have no grant), like hoodie_claims.

create table public.tee_orders (
  id                       uuid primary key default gen_random_uuid(),
  stripe_session_id        text not null unique,
  stripe_payment_intent_id text,
  stripe_invoice_id        text,          -- online course on a monthly plan: the first invoice
  registration_id          uuid references public.registrations(id) on delete set null,
  online_sale_id           uuid references public.online_sales(id) on delete set null,
  email                    text not null, -- the Learn login that chooses it
  name                     text,
  site_language            text,
  tee_key                  text not null, -- as in shop/learner-tees.js
  label                    text not null,
  country                  text not null, -- where it is posted to: set the postage and VAT
  currency                 text not null,
  paid_cents               integer not null, -- tee and postage, VAT included
  tax_cents                integer not null default 0,
  status                   text not null default 'paid'
                             check (status in ('paid', 'ordering', 'ordered', 'refunding', 'refunded')),
  size                     text,
  recipient                jsonb,
  printful_order_id        bigint,
  printful_cost            text,
  stripe_refund_id         text,
  email_sent_at            timestamptz,
  ordered_at               timestamptz,
  refunded_at              timestamptz,
  updated_at               timestamptz not null default now(),
  created_at               timestamptz not null default now()
);

create index tee_orders_email on public.tee_orders (email);
create index tee_orders_registration on public.tee_orders (registration_id);

alter table public.tee_orders enable row level security;
revoke all on public.tee_orders from anon, authenticated;

comment on table public.tee_orders is
  'Learner tees paid for with a seminar or online course (Nathan, 23 Dec 2026). Size and address are chosen in BirdBox Learn, then ordered from Printful.';
