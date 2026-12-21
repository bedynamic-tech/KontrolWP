-- The Cloudways application the owner chose for the site; NULL matches by domain.
ALTER TABLE sites ADD COLUMN cloudways_app_id TEXT;
