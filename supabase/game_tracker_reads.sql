-- Game Tracker picture reads: a daily count of the pictures the
-- game-tracker-read edge function sends to Claude, per caller and for
-- everyone, so the open (no sign-in) reader can't run up the Anthropic bill.
-- No raw IP is kept: a caller's key is 'ip:' plus a SHA-256 of the day, the IP
-- and a server secret. Rows older than 14 days are removed as it goes.
-- Only the edge function uses it, with the service role, through
-- game_tracker_read_bump: anon and authenticated can neither read the table
-- nor call the function. Run by hand in the SQL editor; safe to run again.
create table if not exists public.game_tracker_reads (
  day date not null,
  key text not null,
  count int not null default 0,
  primary key (day, key)
);

alter table public.game_tracker_reads enable row level security;
-- No policies on purpose.
revoke all on public.game_tracker_reads from anon, authenticated;

-- Adds one read for this caller and, while the caller is within its own limit,
-- one for everyone, then returns both counts for today (UTC). A caller already
-- over its limit doesn't use up everyone's. The edge function refuses the read
-- when either count is over its limit (25 per caller, 300 for everyone).
create or replace function public.game_tracker_read_bump(p_ip_hash text, p_ip_limit int default 25)
returns table (ip_count int, all_count int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
begin
  if p_ip_hash is null or length(p_ip_hash) = 0 or length(p_ip_hash) > 128 then
    raise exception 'game_tracker_read_bump: bad ip hash';
  end if;

  delete from game_tracker_reads where day < v_day - 14;

  insert into game_tracker_reads as r (day, key, count)
  values (v_day, 'ip:' || p_ip_hash, 1)
  on conflict (day, key) do update set count = r.count + 1
  returning r.count into ip_count;

  if ip_count > p_ip_limit then
    select coalesce(max(r.count), 0) into all_count
    from game_tracker_reads r
    where r.day = v_day and r.key = 'all';
  else
    insert into game_tracker_reads as r (day, key, count)
    values (v_day, 'all', 1)
    on conflict (day, key) do update set count = r.count + 1
    returning r.count into all_count;
  end if;

  return next;
end;
$$;

revoke execute on function public.game_tracker_read_bump(text, int) from public, anon, authenticated;
grant execute on function public.game_tracker_read_bump(text, int) to service_role;

notify pgrst, 'reload schema';
