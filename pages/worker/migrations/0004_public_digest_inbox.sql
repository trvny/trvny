ALTER TABLE digest_submissions ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1));
DROP INDEX digest_active_date;
CREATE UNIQUE INDEX digest_active_date ON digest_submissions(date)
  WHERE status = 'published' OR (status = 'pending' AND anonymous = 0);
CREATE INDEX digest_anonymous_created ON digest_submissions(created_at) WHERE anonymous = 1;
CREATE INDEX digest_anonymous_pending ON digest_submissions(date) WHERE anonymous = 1 AND status = 'pending';
