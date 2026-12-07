ALTER TABLE digest_submissions ADD COLUMN magazine TEXT CHECK (magazine IS NULL OR json_valid(magazine));
