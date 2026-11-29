-- AIDICT · 0013 · My Picks
-- A member's own reference list of predictions they chose. Private (own rows only), one selection per market per match,
-- added or changed only before kick-off and only while the account has active access. Results are worked out from the
-- official score / corner counts when shown, so nothing here is ever edited after the match.

create table public.user_picks (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  fixture_id   bigint not null references public.fixtures(id) on delete cascade,
  market_id    text not null references public.market_definitions(id),
  outcome_key  text not null check (char_length(outcome_key) between 1 and 40),
  label        text not null check (char_length(label) between 1 and 120),
  probability  numeric(6,5) check (probability between 0 and 1),  -- null for correct score (shown without a percentage)
  snapshot_id  uuid references public.prediction_snapshots(id),
  added_at     timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, fixture_id, market_id)
);
create index user_picks_user_idx on public.user_picks (user_id, added_at desc);

alter table public.user_picks enable row level security;
revoke all on public.user_picks from anon, authenticated;
grant select, insert, update, delete on public.user_picks to authenticated;

-- Before kick-off only, own rows only, active access only.
create or replace function public.fixture_not_started(fid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.fixtures f where f.id = fid and f.kickoff_at > now() and f.status in ('SCHEDULED', 'TIMED'))
$$;
revoke all on function public.fixture_not_started(bigint) from public;
grant execute on function public.fixture_not_started(bigint) to authenticated;

create policy user_picks_own_read on public.user_picks for select to authenticated using (user_id = auth.uid());
create policy user_picks_own_insert on public.user_picks for insert to authenticated
  with check (user_id = auth.uid() and (select public.has_access()) and public.fixture_not_started(fixture_id));
create policy user_picks_own_update on public.user_picks for update to authenticated
  using (user_id = auth.uid() and public.fixture_not_started(fixture_id))
  with check (user_id = auth.uid() and (select public.has_access()) and public.fixture_not_started(fixture_id));
create policy user_picks_own_delete on public.user_picks for delete to authenticated using (user_id = auth.uid());
