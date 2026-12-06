CREATE UNIQUE INDEX IF NOT EXISTS digest_active_date
  ON digest_submissions(date) WHERE status IN ('pending', 'published');
