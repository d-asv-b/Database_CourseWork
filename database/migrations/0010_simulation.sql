CREATE TABLE simulation_control (
    singleton boolean NOT NULL DEFAULT TRUE,
    state text NOT NULL DEFAULT 'STOPPED',
    seed bigint NOT NULL DEFAULT 1,
    interval_ms integer NOT NULL DEFAULT 1000,

    CONSTRAINT pk_simulation_control
        PRIMARY KEY (singleton),

    CONSTRAINT ck_simulation_control_singleton
        CHECK (singleton),

    CONSTRAINT ck_simulation_control_state
        CHECK (state IN ('STOPPED', 'RUNNING', 'PAUSED')),

    CONSTRAINT ck_simulation_control_seed
        CHECK (seed >= 0),

    CONSTRAINT ck_simulation_control_interval_ms
        CHECK (interval_ms BETWEEN 100 AND 3600000)
);

INSERT INTO simulation_control DEFAULT VALUES;

CREATE TABLE simulation_markets (
    market_id bigint NOT NULL,
    reference_price numeric(40, 20) NOT NULL,
    spread_ticks integer NOT NULL DEFAULT 1,
    jitter_ticks integer NOT NULL DEFAULT 0,
    extra_quantity_steps integer NOT NULL DEFAULT 0,

    CONSTRAINT pk_simulation_markets
        PRIMARY KEY (market_id),

    CONSTRAINT fk_simulation_markets_market
        FOREIGN KEY (market_id) REFERENCES markets(id),

    CONSTRAINT ck_simulation_markets_market_id
        CHECK (market_id > 0),

    CONSTRAINT ck_simulation_markets_reference_price
        CHECK (reference_price > 0 AND reference_price <> 'NaN'),

    CONSTRAINT ck_simulation_markets_spread_ticks
        CHECK (spread_ticks > 0),

    CONSTRAINT ck_simulation_markets_jitter_ticks
        CHECK (jitter_ticks >= 0),

    CONSTRAINT ck_simulation_markets_extra_quantity_steps
        CHECK (extra_quantity_steps >= 0)
);

CREATE TABLE simulation_bots (
    user_id bigint NOT NULL,
    market_id bigint NOT NULL,
    strategy text NOT NULL,
    buy_weight integer NOT NULL DEFAULT 5000,
    cancel_weight integer NOT NULL DEFAULT 0,

    CONSTRAINT pk_simulation_bots
        PRIMARY KEY (market_id, user_id),

    CONSTRAINT fk_simulation_bots_user
        FOREIGN KEY (user_id) REFERENCES users(id),

    CONSTRAINT fk_simulation_bots_market
        FOREIGN KEY (market_id) REFERENCES simulation_markets(market_id),

    CONSTRAINT ck_simulation_bots_strategy
        CHECK (strategy IN ('MAKER', 'TAKER')),

    CONSTRAINT ck_simulation_bots_buy_weight
        CHECK (buy_weight BETWEEN 0 AND 10000),

    CONSTRAINT ck_simulation_bots_cancel_weight
        CHECK (cancel_weight BETWEEN 0 AND 10000)
);
