CREATE TABLE simulation_control (
    singleton boolean PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    state text NOT NULL DEFAULT 'STOPPED' CHECK (state IN ('STOPPED', 'RUNNING', 'PAUSED')),
    seed bigint NOT NULL DEFAULT 1 CHECK (seed >= 0),
    interval_ms integer NOT NULL DEFAULT 1000 CHECK (interval_ms BETWEEN 100 AND 3600000)
);

INSERT INTO simulation_control DEFAULT VALUES;

CREATE TABLE simulation_markets (
    market_id bigint PRIMARY KEY REFERENCES markets(id),
    reference_price numeric(40, 20) NOT NULL CHECK (reference_price > 0 AND reference_price <> 'NaN'),
    spread_ticks integer NOT NULL DEFAULT 1 CHECK (spread_ticks > 0),
    jitter_ticks integer NOT NULL DEFAULT 0 CHECK (jitter_ticks >= 0),
    extra_quantity_steps integer NOT NULL DEFAULT 0 CHECK (extra_quantity_steps >= 0),
    CHECK (market_id > 0)
);

CREATE TABLE simulation_bots (
    user_id bigint NOT NULL REFERENCES users(id),
    market_id bigint NOT NULL REFERENCES simulation_markets(market_id),
    strategy text NOT NULL CHECK (strategy IN ('MAKER', 'TAKER')),
    buy_weight integer NOT NULL DEFAULT 5000 CHECK (buy_weight BETWEEN 0 AND 10000),
    cancel_weight integer NOT NULL DEFAULT 0 CHECK (cancel_weight BETWEEN 0 AND 10000),
    PRIMARY KEY (market_id, user_id)
);
