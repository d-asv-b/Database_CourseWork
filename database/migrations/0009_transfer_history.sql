CREATE INDEX idx_fund_transfers_account_history
    ON fund_transfers (account_id, id DESC)
    WHERE status IN ('COMPLETED', 'REJECTED');
