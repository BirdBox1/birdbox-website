-- Mentee photos and details for staff (Nathan, 3 Dec 2026).
-- Mentees keep one profile: their trainer directory profile (photo + details,
-- edited in BirdBox Learn → Trainer Directory). directory_profiles is
-- admin-only, so mentors read just the fields they need for their mentees
-- through this function. Found by login, then email, then other emails,
-- the same way directory-me.mjs finds a profile.
create or replace function public.mentee_profiles()
returns table (mentorship_id uuid, email text, full_name text, headline text, gym_name text,
               city text, country text, photo_path text)
language sql stable security definer set search_path = public as $$
  select m.id, m.email, p.full_name, p.headline, p.gym_name, p.city, p.country, p.photo_path
  from learn_mentorships m
  left join lateral (
    select dp.* from directory_profiles dp
    where lower(dp.email) = lower(m.email) or lower(m.email) = any (select lower(x) from unnest(dp.other_emails) x)
       or dp.user_id = (select u.id from auth.users u where lower(u.email) = lower(m.email) limit 1)
    order by (dp.user_id is not null) desc, dp.updated_at desc nulls last
    limit 1
  ) p on true
  where public.is_staff();
$$;
revoke all on function public.mentee_profiles() from public, anon;
grant execute on function public.mentee_profiles() to authenticated;
