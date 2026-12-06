CREATE TYPE plan_tier AS ENUM ('FREE', 'PRO', 'ENTERPRISE');

CREATE TABLE organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  plan_tier plan_tier NOT NULL DEFAULT 'FREE',
  billing_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  phone_number text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX users_organization_id_idx ON users (organization_id);

COMMENT ON TABLE organizations IS 'Core tenant workspace entity.';
