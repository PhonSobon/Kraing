-- Packages: which pages or recordings somebody sent to another person, and how far they are. The files themselves wait in a
-- Parcel (worker/parcel.js) until the other person has them, and are deleted then. bytes: how much waits there now.
CREATE TABLE packages (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('handwriting', 'speech')),
  from_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, to_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  amount INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, parts INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'sending' CHECK (state IN ('sending', 'waiting', 'working', 'returned', 'finished')),
  created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE INDEX packages_from ON packages (from_id);
CREATE INDEX packages_to ON packages (to_id);
