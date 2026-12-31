-- Connected accounts. "secret" is locked with MASTER_KEY.
CREATE TABLE accounts (id TEXT PRIMARY KEY, network TEXT NOT NULL, server TEXT NOT NULL, ext_id TEXT NOT NULL, name TEXT NOT NULL, secret TEXT NOT NULL, most INTEGER NOT NULL, broken INTEGER NOT NULL DEFAULT 0, made_at INTEGER NOT NULL, UNIQUE (network, server, ext_id));
-- A Mastodon connection that is on its way.
CREATE TABLE joins (hash TEXT PRIMARY KEY, session TEXT NOT NULL, server TEXT NOT NULL, secret TEXT NOT NULL, ends_at INTEGER NOT NULL);
-- The pictures themselves are in KV, under the same id.
CREATE TABLE media (id TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, made_at INTEGER NOT NULL);
-- accounts, versions and media are JSON: ["id"], {"id": "own text"}, [{"id", "alt"}]
CREATE TABLE posts (id TEXT PRIMARY KEY, text TEXT NOT NULL, versions TEXT NOT NULL, accounts TEXT NOT NULL, media TEXT NOT NULL, at INTEGER, planned INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 1, made_at INTEGER NOT NULL, changed_at INTEGER NOT NULL);
CREATE INDEX posts_at ON posts (planned, at);
-- One row for each account a post goes to. state: waiting, sending, done, failed, unsure
-- "code" stays the same for every try, so a network can tell a second try from a second post.
CREATE TABLE sends (id TEXT PRIMARY KEY, post_id TEXT NOT NULL, account_id TEXT NOT NULL, network TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', at INTEGER NOT NULL, next_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, lease TEXT, lease_until INTEGER, code TEXT, first_at INTEGER, maybe INTEGER NOT NULL DEFAULT 0, url TEXT, error TEXT, done_at INTEGER, UNIQUE (post_id, account_id));
CREATE INDEX sends_due ON sends (state, next_at);
CREATE INDEX sends_at ON sends (at);
CREATE INDEX sends_account ON sends (account_id, state);
