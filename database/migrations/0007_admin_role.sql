INSERT INTO roles (name, permission_code)
VALUES ('ADMIN', 15)
ON CONFLICT (name) DO NOTHING;
