-- v2 data model.
--   trades          one row per buy/sell, owned by a user (replaces user_transaction_rows)
--   price_symbols   per-symbol fetch state for the shared market data cache
--   prices          daily closes (split-adjusted, not dividend-adjusted)
--   price_events    dividends and splits
--   load_portfolio  one RPC returning trades + cached market data in a single round trip
-- Additive only: the legacy tables (user_transaction_rows, ticker_*) are left untouched.

create table if not exists public.trades (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date        date not null,
  ticker      text not null check (ticker <> ''),
  exchange    text not null,                         -- 'US' | 'ASX' (see markets.ts)
  currency    text not null,                         -- price and fees are in this currency
  side        text not null check (side in ('BUY', 'SELL')),
  quantity    numeric not null check (quantity > 0),
  price       numeric not null check (price >= 0),   -- per share
  fees        numeric not null default 0,
  account     text,                                  -- e.g. 'Superhero', 'IBKR'
  source      text not null default 'manual',        -- 'manual' | 'csv' | 'ibkr' | 'legacy'
  external_id text,                                  -- broker id for idempotent sync, e.g. 'ibkr:123'
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint trades_user_external_id_key unique (user_id, external_id)
);

create index if not exists trades_user_date_idx on public.trades (user_id, date);

alter table public.trades enable row level security;

drop policy if exists trades_owner on public.trades;
create policy trades_owner on public.trades
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists trades_touch_updated_at on public.trades;
create trigger trades_touch_updated_at
  before update on public.trades
  for each row execute function public.touch_updated_at();

-- Shared market data. Public information: any signed-in user can read it; only the
-- backend's database connection writes it.
create table if not exists public.price_symbols (
  symbol       text primary key,      -- Yahoo symbol: 'VOO', 'CBA.AX', 'AUDUSD=X'
  currency     text,
  timezone     text,                  -- exchange time zone, e.g. 'America/New_York'
  history_from date,                  -- earliest date requested; earlier history is unknown
  fetched_at   timestamptz,           -- last fetch attempt
  error        text                   -- last fetch error, null when it succeeded
);

create table if not exists public.prices (
  symbol text not null,
  date   date not null,
  close  double precision not null,
  primary key (symbol, date)
);

create table if not exists public.price_events (
  symbol text not null,
  date   date not null,
  kind   text not null check (kind in ('div', 'split')),
  value  double precision not null,   -- div: cash per share; split: new shares per old share
  primary key (symbol, date, kind)
);

alter table public.price_symbols enable row level security;
alter table public.prices enable row level security;
alter table public.price_events enable row level security;

drop policy if exists price_symbols_read on public.price_symbols;
create policy price_symbols_read on public.price_symbols for select to authenticated using (true);
drop policy if exists prices_read on public.prices;
create policy prices_read on public.prices for select to authenticated using (true);
drop policy if exists price_events_read on public.price_events;
create policy price_events_read on public.price_events for select to authenticated using (true);

-- Ticker + market -> Yahoo symbol. Keep in step with priceSymbol() in frontend/src/lib/markets.ts.
create or replace function public.price_symbol(p_ticker text, p_exchange text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case upper(p_exchange)
    when 'ASX' then upper(trim(p_ticker)) || '.AX'
    else regexp_replace(upper(trim(p_ticker)), '[. ]', '-', 'g')
  end
$$;

-- Everything the app needs in one round trip.
--   p_symbols: symbols wanted on top of the caller's traded ones (benchmarks, FX)
--   p_since:   {"VOO": "2026-12-01", ...} only bars on or after that date (the client
--              already caches older ones); symbols not listed get their full history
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
