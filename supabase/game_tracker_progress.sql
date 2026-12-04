-- Game Tracker sync: one row per user holding the app's whole progress
-- document, so phone, Mac and Windows stay in step (js/sync.js).
-- Applied to the Supabase project "One Life Test" on 2026-12-04.
-- rev is bumped on every write; the app only overwrites the rev it last read.
create table if not exists public.game_tracker_progress (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  rev bigint not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.game_tracker_progress enable row level security;

create policy "game_tracker_progress: read own" on public.game_tracker_progress
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "game_tracker_progress: insert own" on public.game_tracker_progress
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "game_tracker_progress: update own" on public.game_tracker_progress
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "game_tracker_progress: delete own" on public.game_tracker_progress
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.game_tracker_progress from anon;
grant select, insert, update, delete on public.game_tracker_progress to authenticated;
