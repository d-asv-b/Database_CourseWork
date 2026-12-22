BEGIN;

-- Accept only the expected constraint violation, never an arbitrary SQL error.
CREATE FUNCTION pg_temp.expect_violation(expected text, stmt text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    actual text;
BEGIN
    BEGIN
        EXECUTE stmt;
    EXCEPTION WHEN integrity_constraint_violation THEN
        GET STACKED DIAGNOSTICS actual = CONSTRAINT_NAME;
        IF actual IS DISTINCT FROM expected THEN
            RAISE;
        END IF;
        RETURN;
    END;
    RAISE EXCEPTION 'Expected % for %', expected, stmt;
END $$;

INSERT INTO users (id, email, name, pwd_hash)
VALUES (-1, 'test@example.org', 'Alice', 'hash'), (-2, 'other@example.org', 'Bob', 'hash');
INSERT INTO roles (id, name, permission_code) VALUES (-1, 'reader', 1), (-2, 'writer', 2);
INSERT INTO user_roles VALUES (-1, -1), (-1, -2), (-2, -1);

INSERT INTO user_sessions (id, user_id, access_token_hash, refresh_token_hash,
                           access_expires_at, expires_at, ip, user_agent)
VALUES (-1, -1, 'a1', 'r1', now() + interval '5 min', now() + interval '1 day', '::1', 'test'),
       (-2, -1, 'a2', 'r2', now() + interval '1 h', now() + interval '1 h', '127.0.0.1', 'test');
UPDATE user_sessions SET revoked_at = now() WHERE id = -2;

DO $$
BEGIN
    PERFORM pg_temp.expect_violation('uq_users_email',
        $q$UPDATE users SET email = 'test@example.org' WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('ck_users_email',
        $q$UPDATE users SET email = ' Alice@example.org ' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_users_status',
        $q$UPDATE users SET status = 'UNKNOWN' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('uq_roles_name',
        $q$UPDATE roles SET name = 'reader' WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('pk_user_roles', 'INSERT INTO user_roles VALUES (-1, -1)');
    PERFORM pg_temp.expect_violation('fk_user_roles_user', 'INSERT INTO user_roles VALUES (-3, -1)');
    PERFORM pg_temp.expect_violation('fk_user_roles_role', 'INSERT INTO user_roles VALUES (-1, -3)');
    PERFORM pg_temp.expect_violation('fk_user_sessions_user',
        'UPDATE user_sessions SET user_id = -3 WHERE id = -1');
    PERFORM pg_temp.expect_violation('uq_user_sessions_access',
        $q$UPDATE user_sessions SET access_token_hash = 'a1' WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('uq_user_sessions_refresh',
        $q$UPDATE user_sessions SET refresh_token_hash = 'r1' WHERE id = -2$q$);
    PERFORM pg_temp.expect_violation('ck_user_sessions_hashes',
        $q$UPDATE user_sessions SET access_token_hash = '' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_user_sessions_expiry',
        'UPDATE user_sessions SET access_expires_at = created_at WHERE id = -1');
    PERFORM pg_temp.expect_violation('ck_user_sessions_expiry',
        'UPDATE user_sessions SET expires_at = created_at WHERE id = -1');
    PERFORM pg_temp.expect_violation('ck_user_sessions_revocation',
        $q$UPDATE user_sessions SET revoked_at = created_at - interval '1 s' WHERE id = -1$q$);
    PERFORM pg_temp.expect_violation('ck_user_sessions_usage',
        $q$UPDATE user_sessions SET last_used_at = created_at - interval '1 s' WHERE id = -1$q$);
END $$;

ROLLBACK;
