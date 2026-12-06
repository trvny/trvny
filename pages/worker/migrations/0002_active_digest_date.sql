UPDATE digest_submissions
SET status = 'rejected', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status = 'pending' AND id IN (
  SELECT id FROM (
    SELECT id, status, ROW_NUMBER() OVER (
      PARTITION BY date
      ORDER BY CASE status WHEN 'published' THEN 0 ELSE 1 END, created_at, id
    ) AS position
    FROM digest_submissions WHERE status IN ('pending', 'published')
  ) WHERE status = 'pending' AND position > 1
);
CREATE UNIQUE INDEX IF NOT EXISTS digest_active_date
  ON digest_submissions(date) WHERE status IN ('pending', 'published');
