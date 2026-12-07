UPDATE digest_submissions SET status='rejected', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE anonymous=1 AND status='pending' AND EXISTS (
  SELECT 1 FROM digest_submissions p WHERE p.date=digest_submissions.date AND p.status='published'
);
CREATE TRIGGER IF NOT EXISTS digest_public_after_insert AFTER INSERT ON digest_submissions
WHEN NEW.status='published'
BEGIN
  UPDATE digest_submissions SET status='rejected',updated_at=NEW.updated_at
  WHERE date=NEW.date AND anonymous=1 AND status='pending' AND id<>NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS digest_public_after_publish AFTER UPDATE OF status ON digest_submissions
WHEN NEW.status='published' AND OLD.status<>'published'
BEGIN
  UPDATE digest_submissions SET status='rejected',updated_at=NEW.updated_at
  WHERE date=NEW.date AND anonymous=1 AND status='pending' AND id<>NEW.id;
END;
