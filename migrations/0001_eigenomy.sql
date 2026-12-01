create table eigenomy_orders (
 id uuid primary key, user_id text not null,
 operation text not null check(operation in ('survey','twins')), argument integer not null,
 currency text not null default 'usd' check(currency='usd'),
 amount_minor integer not null check(amount_minor>0),
 creator_bps integer not null check(creator_bps between 1000 and 10000),
 creator_account text not null check(creator_account ~ '^acct_[A-Za-z0-9]+
 created_at timestamptz not null default now(),
 stripe_session_id text unique, stripe_intent_id text unique,
 result jsonb, captured_at timestamptz, cancelled_at timestamptz,
 creator_minor integer generated always as (case when captured_at is null then 0 else ((amount_minor::bigint*creator_bps+9999)/10000)::integer end) stored,
 research_minor integer generated always as (case when captured_at is null then 0 else amount_minor-((amount_minor::bigint*creator_bps+9999)/10000)::integer end) stored,
 check((operation='survey' and argument between 961 and 1000000) or (operation='twins' and argument between 128 and 4096)),
 check(captured_at is null or (result is not null and stripe_intent_id is not null and cancelled_at is null))
);
create index eigenomy_orders_user on eigenomy_orders(user_id,created_at desc);
),
 created_at timestamptz not null default now(),
 stripe_session_id text unique, stripe_intent_id text unique,
 result jsonb, captured_at timestamptz, cancelled_at timestamptz,
 creator_minor integer generated always as (case when captured_at is null then 0 else ((amount_minor::bigint*creator_bps+9999)/10000)::integer end) stored,
 research_minor integer generated always as (case when captured_at is null then 0 else amount_minor-((amount_minor::bigint*creator_bps+9999)/10000)::integer end) stored,
 check((operation='survey' and argument between 961 and 1000000) or (operation='twins' and argument between 128 and 4096)),
 check(captured_at is null or (result is not null and stripe_intent_id is not null and cancelled_at is null))
);
create index eigenomy_orders_user on eigenomy_orders(user_id,created_at desc);
