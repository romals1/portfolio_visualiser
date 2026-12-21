-- Trade tags. A trade can carry many tags. A tag holds trades two ways:
--   rule       auto-tag rule, evaluated in the browser (frontend/src/lib/tags.ts), so new and
--              synced trades are tagged without writing rows. Null = manual only.
--              {"account": ["IBKR"], "exchange": ["US"], "currency": [...], "ticker": [...],
--               "from": "2026-06-01", "to": "2026-06-30"}  (fields AND, values within a field OR)
--   trade_tags manual assignments, on top of the rule.
-- load_portfolio now also returns {tags, trade_tags}.

create table if not exists public.tags (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null check (name <> ''),
  color      text,
  rule       jsonb,
  created_at timestamptz not null default now(),
  constraint tags_user_name_key unique (user_id, name)
);

create table if not exists public.trade_tags (
  trade_id uuid not null references public.trades (id) on delete cascade,
  tag_id   uuid not null references public.tags (id) on delete cascade,
  user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  primary key (trade_id, tag_id)
);

create index if not exists trade_tags_user_idx on public.trade_tags (user_id);
create index if not exists trade_tags_tag_idx on public.trade_tags (tag_id);

alter table public.tags enable row level security;
alter table public.trade_tags enable row level security;

drop policy if exists tags_owner on public.tags;
create policy tags_owner on public.tags
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Both ends of a link must belong to the caller.
drop policy if exists trade_tags_owner on public.trade_tags;
create policy trade_tags_owner on public.trade_tags
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.trades t where t.id = trade_id and t.user_id = (select auth.uid()))
    and exists (select 1 from public.tags g where g.id = tag_id and g.user_id = (select auth.uid()))
  );

create or replace function public.load_portfolio(
  p_symbols text[] default '{}',
  p_since jsonb default '{}'
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with my_trades as (
    select t.* from public.trades t where t.user_id = (select auth.uid())
  ),
  syms as (
    select s.symbol, (p_since ->> s.symbol)::date as since
    from (
      select public.price_symbol(ticker, exchange) as symbol from my_trades
      union
      select unnest(p_symbols)
    ) s
  )
  select jsonb_build_object(
    'trades', coalesce(
      (select jsonb_agg(to_jsonb(t) - 'user_id' order by t.date, t.created_at) from my_trades t),
      '[]'::jsonb),
    'tags', coalesce(
      (select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color, 'rule', g.rule)
                        order by g.created_at, g.name)
       from public.tags g where g.user_id = (select auth.uid())),
      '[]'::jsonb),
    'trade_tags', coalesce(
      (select jsonb_agg(jsonb_build_object('trade_id', x.trade_id, 'tag_id', x.tag_id))
       from public.trade_tags x where x.user_id = (select auth.uid())),
      '[]'::jsonb),
    'symbols', coalesce(
      (select jsonb_agg(to_jsonb(m)) from public.price_symbols m join syms using (symbol)),
      '[]'::jsonb),
    'bars', coalesce(
      (select jsonb_object_agg(x.symbol, jsonb_build_object('d', x.d, 'c', x.c))
       from (
         select p.symbol, jsonb_agg(p.date order by p.date) as d, jsonb_agg(p.close order by p.date) as c
         from public.prices p
         join syms s on s.symbol = p.symbol
         where s.since is null or p.date >= s.since
         group by p.symbol
       ) x),
      '{}'::jsonb),
    'events', coalesce(
      (select jsonb_agg(jsonb_build_object('symbol', e.symbol, 'date', e.date, 'kind', e.kind, 'value', e.value)
                        order by e.symbol, e.date)
       from public.price_events e join syms using (symbol)),
      '[]'::jsonb)
  )
$$;

revoke execute on function public.load_portfolio(text[], jsonb) from public, anon;
grant execute on function public.load_portfolio(text[], jsonb) to authenticated;
