-- Interactive Brokers Flex Web Service settings, one row per user (see frontend/src/lib/ibkr.ts).
-- The token only grants read-only Flex reports; it is readable by its owner alone (RLS) and is
-- sent to the API per sync request, which never stores it. Idempotent: safe to re-run.

create table if not exists public.ibkr_settings (
  user_id        uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  token          text not null,
  query_ids      text[] not null check (cardinality(query_ids) between 1 and 3),
  last_synced_at timestamptz,
  updated_at     timestamptz not null default now()
);

alter table public.ibkr_settings enable row level security;

drop policy if exists ibkr_settings_owner on public.ibkr_settings;
create policy ibkr_settings_owner on public.ibkr_settings
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop trigger if exists ibkr_settings_touch_updated_at on public.ibkr_settings;
create trigger ibkr_settings_touch_updated_at
  before update on public.ibkr_settings
  for each row execute function public.touch_updated_at();
