CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text
);

CREATE UNIQUE INDEX users_email_idx ON users (email);
