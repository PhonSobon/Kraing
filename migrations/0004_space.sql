-- How many bytes of photos and recordings an account has online (worker/store.js).
ALTER TABLE users ADD COLUMN space INTEGER NOT NULL DEFAULT 0;
