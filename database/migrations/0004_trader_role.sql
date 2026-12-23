INSERT INTO roles (name, permission_code)
VALUES ('TRADER', 0)
ON CONFLICT (name) DO NOTHING;
