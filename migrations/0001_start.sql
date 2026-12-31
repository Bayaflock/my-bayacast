-- One owner. The row is made during setup and counts only when "ready" is 1.
CREATE TABLE owner (id INTEGER PRIMARY KEY CHECK (id = 1), user_handle TEXT NOT NULL, totp TEXT, totp_step INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0, codes_seen INTEGER NOT NULL DEFAULT 0, made_at INTEGER NOT NULL);
CREATE TABLE passkeys (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, label TEXT NOT NULL, made_at INTEGER NOT NULL, used_at INTEGER);
-- Only hashes: the codes and cookies themselves are never stored.
CREATE TABLE recovery (hash TEXT PRIMARY KEY);
CREATE TABLE sessions (hash TEXT PRIMARY KEY, stage TEXT NOT NULL, challenge TEXT, secret TEXT, device TEXT NOT NULL, proved_at INTEGER NOT NULL DEFAULT 0, made_at INTEGER NOT NULL, ends_at INTEGER NOT NULL);
CREATE INDEX sessions_ends ON sessions (ends_at);
-- Answers of a passkey that were used, so that none counts twice.
CREATE TABLE used (hash TEXT PRIMARY KEY, ends_at INTEGER NOT NULL);
CREATE TABLE misses (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX misses_kind ON misses (kind, at);
