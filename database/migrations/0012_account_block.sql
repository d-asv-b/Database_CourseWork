ALTER TABLE accounts
    ADD COLUMN blocked boolean NOT NULL DEFAULT FALSE,
    ADD CONSTRAINT ck_accounts_blocked_owner CHECK (NOT blocked OR account_type = 'USER');
