-- Everything Kraing keeps: accounts, connected AI apps and the activity log. No photo, audio or text of anybody's data.
CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'annotator', 'inspector')),
  active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1,
  password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
  created TEXT NOT NULL, last_login TEXT, last_seen TEXT
);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, until INTEGER NOT NULL);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE connections (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  app TEXT NOT NULL, client TEXT NOT NULL, created TEXT NOT NULL, last_used TEXT NOT NULL
);
CREATE INDEX connections_user ON connections (user_id);
CREATE TABLE tokens (hash TEXT PRIMARY KEY, connection TEXT NOT NULL REFERENCES connections ON DELETE CASCADE, kind TEXT NOT NULL, until INTEGER NOT NULL, used INTEGER);
CREATE INDEX tokens_connection ON tokens (connection);
CREATE TABLE codes (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, until INTEGER NOT NULL,
  app TEXT NOT NULL, client TEXT NOT NULL, uri TEXT NOT NULL, challenge TEXT NOT NULL);

-- amount: how many pages, lines or clips. username stays when the account is deleted.
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, username TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1, ip TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX activity_user ON activity (username, id);
CREATE INDEX activity_at ON activity (at);

CREATE TABLE limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, resets_at INTEGER NOT NULL);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO meta VALUES ('salt_secret', lower(hex(randomblob(32)))), ('sign_secret', lower(hex(randomblob(32))));
