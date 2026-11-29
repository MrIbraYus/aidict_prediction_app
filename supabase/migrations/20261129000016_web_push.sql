-- AIDICT · 0016 · Web push delivery
-- Every in-app notification is also sent as a phone/desktop push to the member's subscribed devices. A notification
-- starts 'pending'; the server's dispatcher claims a batch (claim_push_batch, service role only, safe to run twice at
-- once), sends it with web-push and records the outcome. Notifications older than a day are never pushed late.

alter table public.notifications add column if not exists push_status text
  check (push_status in ('pending', 'sending', 'sent', 'none', 'muted', 'failed', 'skipped', 'expired'));
update public.notifications set push_status = 'skipped' where push_status is null;  -- never push old news
alter table public.notifications alter column push_status set default 'pending';
create index if not exists notifications_push_pending_idx on public.notifications (id) where push_status = 'pending';

-- One row per browser: when someone else signs in on the same phone, the subscription moves to them.
delete from public.push_subscriptions a using public.push_subscriptions b
  where a.endpoint is not null and a.endpoint = b.endpoint and a.id < b.id;
create unique index if not exists push_subscriptions_endpoint_key on public.push_subscriptions (endpoint); -- nulls (app tokens) stay distinct

create or replace function public.claim_push_batch(p_limit int default 200)
returns table (id bigint, user_id uuid, category text, title text, body text, fixture_id bigint, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  update public.notifications x set push_status = 'expired' where x.push_status = 'pending' and x.created_at < now() - interval '1 day';
  return query
  update public.notifications n set push_status = 'sending'
  where n.id in (
    select p.id from public.notifications p where p.push_status = 'pending' order by p.id limit greatest(1, least(p_limit, 500))
    for update skip locked
  )
  returning n.id, n.user_id, n.category::text, n.title, n.body, n.fixture_id, n.created_at;
end $$;
revoke all on function public.claim_push_batch(int) from public, anon, authenticated;
grant execute on function public.claim_push_batch(int) to service_role;
