ALTER TABLE users ADD COLUMN phone_number text;
ALTER TABLE users ALTER COLUMN email SET NOT NULL;
ALTER TABLE users RENAME COLUMN email TO email_address;

CREATE TYPE status AS ENUM ('active', 'disabled');
ALTER TABLE users ADD COLUMN status status DEFAULT 'active';
ALTER TYPE status ADD VALUE 'invited';

COMMENT ON TABLE users IS 'Application users.';
