-- One-off copy of legacy user_transaction_rows into trades, for users who have no
-- trades yet. Safe to re-run: it does nothing once a user has any trades.
insert into public.trades (user_id, date, ticker, exchange, currency, side, quantity, price, fees, source, created_at)
select
  u.user_id,
  u.date,
  upper(trim(u.ticker)),
  upper(trim(u.exchange)),
  coalesce(u.currency, case when upper(u.exchange) = 'ASX' then 'AUD' else 'USD' end),
  upper(u.action),
  u.quantity,
  u.price,
  coalesce(u.fees, 0),
  'legacy',
  u.created_at
from public.user_transaction_rows u
where upper(u.action) in ('BUY', 'SELL')
  and u.quantity > 0
  and not exists (select 1 from public.trades t where t.user_id = u.user_id);
