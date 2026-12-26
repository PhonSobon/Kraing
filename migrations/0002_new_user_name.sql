-- home: under which name the browser keeps the work of this account. It stays when the user name changes.
ALTER TABLE users ADD COLUMN home TEXT;
UPDATE users SET home = username;
