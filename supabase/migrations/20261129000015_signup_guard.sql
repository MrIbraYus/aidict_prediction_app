-- AIDICT · 0015 · Sign-up guard
-- Where each account was created, so one phone or computer can only create one account and one network can only
-- create a few per day. Only keyed hashes are kept (never the raw device ID or network address). Server-only:
-- RLS is on with no policies, so only the service key reads or writes it. Deleting an account frees its device.

create table public.signup_origins (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  device_hash   text not null,
  network_hash  text,               -- null when the network address could not be read reliably
  created_at    timestamptz not null default now()
);
create index signup_origins_device_idx on public.signup_origins (device_hash);
create index signup_origins_network_idx on public.signup_origins (network_hash, created_at desc);

alter table public.signup_origins enable row level security;
revoke all on public.signup_origins from public, anon, authenticated;

-- Owner-adjustable limits (Admin → Access). per_network_24h: new accounts allowed per network per 24 hours.
insert into public.app_settings (key, value) values ('signup_limits', '{"one_per_device": true, "per_network_24h": 2}')
on conflict (key) do nothing;
