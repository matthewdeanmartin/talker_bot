-- talker_bot. One owner, one bot account. Times are unix seconds, Mastodon IDs are TEXT.
CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, note TEXT NOT NULL);

CREATE TABLE owner_sessions (
  token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, handle TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);

-- What happened. Never tokens, message text or upstream errors.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, owner TEXT NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT, outcome TEXT NOT NULL, detail TEXT
);

-- Exactly one row. Everything risky starts off.
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  live INTEGER NOT NULL DEFAULT 0 CHECK (live IN (0, 1)),
  replies INTEGER NOT NULL DEFAULT 1 CHECK (replies IN (0, 1)),
  private_replies INTEGER NOT NULL DEFAULT 0 CHECK (private_replies IN (0, 1)),
  posts INTEGER NOT NULL DEFAULT 0 CHECK (posts IN (0, 1)),
  agent INTEGER NOT NULL DEFAULT 0 CHECK (agent IN (0, 1)),
  builtin INTEGER NOT NULL DEFAULT 1 CHECK (builtin IN (0, 1)),
  second_look INTEGER NOT NULL DEFAULT 0 CHECK (second_look IN (0, 1)),
  server_policy TEXT NOT NULL DEFAULT 'best_effort' CHECK (server_policy IN ('ignore', 'best_effort', 'pedantic')),
  unwritten_rules INTEGER NOT NULL DEFAULT 1 CHECK (unwritten_rules IN (0, 1)),
  model TEXT NOT NULL DEFAULT 'openai/gpt-6-luna',
  model_calls_per_day INTEGER NOT NULL DEFAULT 50 CHECK (model_calls_per_day BETWEEN 0 AND 1000),
  persona TEXT NOT NULL DEFAULT 'A calm, curious and neutral conversational bot. Helpful, brief and plain spoken. Says when it does not know.',
  topics TEXT NOT NULL DEFAULT ''
);
INSERT INTO settings (id) VALUES (1);

CREATE TABLE bot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  instance TEXT NOT NULL, account_id TEXT NOT NULL, username TEXT NOT NULL, handle TEXT NOT NULL,
  token_sealed TEXT NOT NULL, client_id TEXT NOT NULL, client_secret_sealed TEXT NOT NULL,
  profile TEXT NOT NULL,            -- JSON {bot, bio}
  live_rules TEXT NOT NULL,         -- JSON [string], bot and AI clauses seen on the server
  rules_at INTEGER NOT NULL, verified_at INTEGER NOT NULL,
  mention_cursor TEXT, backoff_until INTEGER NOT NULL DEFAULT 0
);

-- Owner decisions on a server's vague, new or permission clauses.
CREATE TABLE policy_answers (
  instance TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL CHECK (answer IN ('ok', 'stop')),
  note TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (instance, question)
);

CREATE TABLE feeds (
  url TEXT PRIMARY KEY, name TEXT NOT NULL, health TEXT NOT NULL DEFAULT 'new', fetched_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE stories (
  id TEXT PRIMARY KEY, feed TEXT NOT NULL REFERENCES feeds(url) ON DELETE CASCADE,
  url TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT NOT NULL, seen_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'drafting', 'drafted', 'declined', 'off_topic', 'error')),
  lease INTEGER NOT NULL DEFAULT 0
);

-- People who spoke to the bot. A gated mention keeps no text.
CREATE TABLE mentions (
  id TEXT PRIMARY KEY, author_id TEXT NOT NULL, acct TEXT NOT NULL, text TEXT NOT NULL, bot_said TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL, thread TEXT NOT NULL, aside INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
  gate TEXT, state TEXT NOT NULL CHECK (state IN ('open', 'gated', 'drafting', 'drafted', 'declined', 'error')),
  lease INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE opt_outs (acct TEXT PRIMARY KEY, source TEXT NOT NULL, at INTEGER NOT NULL);

-- Every revision is kept, so a change can be reverted.
CREATE TABLE opinions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, stance TEXT NOT NULL, basis TEXT NOT NULL,
  author TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX opinions_key ON opinions (key, seq);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('post', 'reply')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn', 'publishing', 'published', 'failed', 'uncertain')),
  author TEXT NOT NULL,             -- 'builtin:<model>', 'agent:<client>' or 'owner'
  request TEXT NOT NULL,
  text TEXT NOT NULL,               -- commentary only
  body TEXT NOT NULL,               -- exactly what is published
  visibility TEXT NOT NULL,
  digest TEXT NOT NULL,             -- covers body, visibility, reply target and policy version
  story TEXT REFERENCES stories(id) ON DELETE SET NULL,
  mention TEXT REFERENCES mentions(id),
  flags TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  approved_at INTEGER, approved_digest TEXT, claimed_at INTEGER,
  status_id TEXT, status_url TEXT, error TEXT,
  UNIQUE (author, request)
);
CREATE INDEX drafts_status ON drafts (status, approved_at);
CREATE INDEX drafts_claimed ON drafts (claimed_at);
-- One live draft per mention and per story, whoever writes it.
CREATE UNIQUE INDEX drafts_mention ON drafts (mention) WHERE mention IS NOT NULL AND status NOT IN ('rejected', 'withdrawn');
CREATE UNIQUE INDEX drafts_story ON drafts (story) WHERE story IS NOT NULL AND status NOT IN ('rejected', 'withdrawn');

CREATE TABLE usage (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL);

CREATE TABLE mcp_grants (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, client_id TEXT NOT NULL, audience TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  code_hash TEXT UNIQUE, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL,
  access_hash TEXT UNIQUE, access_until INTEGER, refresh_hash TEXT UNIQUE,
  created_at INTEGER NOT NULL, calls INTEGER NOT NULL DEFAULT 0
);

INSERT INTO schema_version VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'init');
