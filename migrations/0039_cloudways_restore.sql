-- When KontrolWP last restored the site from a Cloudways backup (seconds), and
-- the operation it is following: "restore:<id>" or "undo:<id>". NULL when there
-- is no restore to undo.
ALTER TABLE sites ADD COLUMN cloudways_restored_at INTEGER;
ALTER TABLE sites ADD COLUMN cloudways_restore_operation TEXT;
