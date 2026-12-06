CREATE TABLE IF NOT EXISTS digest_submissions (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  markdown TEXT NOT NULL,
  content_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'published', 'rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  topics TEXT NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX IF NOT EXISTS digest_published_date
  ON digest_submissions(date) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS digest_pending_created
  ON digest_submissions(created_at) WHERE status = 'pending';
