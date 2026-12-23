-- Ошибка другого ограничения не должна засчитываться как успешная проверка.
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
