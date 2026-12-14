-- The blog in other languages (Nathan, 14 Dec 2026).
-- One row per post per language, written only by the hourly
-- blog-translate-background function (service role). Anyone can read the
-- translation of a published post, the same as the post itself.

create table if not exists public.blog_post_translations (
  post_id       uuid not null references public.blog_posts(id) on delete cascade,
  lang          text not null,
  title         text not null,
  excerpt       text,
  author_bio    text,
  blocks        jsonb not null,
  source_hash   text not null,   -- which English version this was made from
  model         text,
  translated_at timestamptz not null default now(),
  primary key (post_id, lang)
);

alter table public.blog_post_translations enable row level security;

create policy blog_translations_public_read
  on public.blog_post_translations
  for select to anon, authenticated
  using (exists (
    select 1 from public.blog_posts p
    where p.id = post_id and p.status = 'published'
  ));

grant select on public.blog_post_translations to anon, authenticated;
