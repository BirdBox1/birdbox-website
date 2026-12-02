-- BirdBox Mentorship video calls + transcripts (Nathan, 3 Dec 2026).
-- Applied 3 Dec 2026 with Nathan's yes. New columns only; tables stay locked.
alter table public.mentor_settings
  add column if not exists call_language text not null default 'en';   -- the mentor's usual call language
alter table public.mentor_bookings
  add column if not exists host_url text,             -- the mentor's (host) room link
  add column if not exists meeting_id text,           -- Whereby meeting id
  add column if not exists call_language text,        -- language chosen at Start call (Whereby code)
  add column if not exists room_opened_at timestamptz,
  add column if not exists transcription_id text,     -- from Whereby's transcription.finished
  add column if not exists transcript text,           -- the text only; no video is kept
  add column if not exists transcript_ready_at timestamptz;
create index if not exists mentor_bookings_meeting on public.mentor_bookings (meeting_id);
