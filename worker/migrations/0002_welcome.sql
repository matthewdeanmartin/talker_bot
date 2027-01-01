-- Whose conversation it is, and when the person spoke, so a welcome can be checked again.
ALTER TABLE mentions ADD COLUMN hosts TEXT NOT NULL DEFAULT '[]';
ALTER TABLE mentions ADD COLUMN said_at INTEGER NOT NULL DEFAULT 0;
UPDATE mentions SET said_at=at;

-- Mastodon rings when someone speaks to the bot. Only a hash of the address is kept.
ALTER TABLE bot ADD COLUMN origin TEXT NOT NULL DEFAULT '';
ALTER TABLE bot ADD COLUMN bell TEXT;
ALTER TABLE bot ADD COLUMN server_key TEXT;
ALTER TABLE bot ADD COLUMN bell_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot ADD COLUMN rung_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot ADD COLUMN listened_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX audit_age ON audit_log (at);
INSERT INTO schema_version VALUES (2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'whose conversation it is, push and log retention');
