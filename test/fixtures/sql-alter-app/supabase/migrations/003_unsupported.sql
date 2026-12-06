ALTER TABLE users ALTER COLUMN phone_number TYPE varchar(32) USING phone_number::varchar(32);
ALTER TABLE users ADD COLUMN ignored text;
