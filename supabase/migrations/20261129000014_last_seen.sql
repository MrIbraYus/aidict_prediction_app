-- AIDICT · 0014 · Last seen
-- When each account last used the app, so the owner can see who is online now. Written only through touch_last_seen()
-- (the signed-in user's own row, at most once a minute); read by admins on the Users page with the service key.

alter table public.user_profiles add column if not exists last_seen_at timestamptz;

create or replace function public.touch_last_seen() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  insert into public.user_profiles as p (user_id, last_seen_at) values (auth.uid(), now())
  on conflict (user_id) do update set last_seen_at = now()
  where p.last_seen_at is null or p.last_seen_at < now() - interval '1 minute';
end $$;
revoke all on function public.touch_last_seen() from public, anon;
grant execute on function public.touch_last_seen() to authenticated;
