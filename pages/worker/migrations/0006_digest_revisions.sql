ALTER TABLE digest_submissions ADD COLUMN ibc_author TEXT;
ALTER TABLE digest_submissions ADD COLUMN edited_by TEXT;
ALTER TABLE digest_submissions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
CREATE TABLE digest_revisions (
  issue_id TEXT NOT NULL REFERENCES digest_submissions(id),
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  markdown TEXT NOT NULL,
  magazine TEXT,
  content_hash TEXT NOT NULL,
  topics TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edited_by TEXT,
  PRIMARY KEY (issue_id, revision)
);
CREATE TRIGGER digest_archive_revision BEFORE UPDATE OF revision ON digest_submissions
WHEN OLD.status = 'published' AND NEW.revision = OLD.revision + 1
BEGIN
  INSERT INTO digest_revisions
    (issue_id,revision,title,description,markdown,magazine,content_hash,topics,updated_at,edited_by)
  VALUES
    (OLD.id,OLD.revision,OLD.title,OLD.description,OLD.markdown,OLD.magazine,OLD.content_hash,OLD.topics,OLD.updated_at,OLD.edited_by);
END;
