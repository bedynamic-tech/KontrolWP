-- Instant indexing for static sites (src/worker/sites/static-indexnow.ts). The
-- key is public: the site serves it as {key}.txt. pages is a JSON object of the
-- sitemap's addresses and last changes when search engines were last told, NULL
-- before the first read. log is a JSON array of the latest submissions.
CREATE TABLE static_indexnow (
  site_id INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  key TEXT NOT NULL,
  pages TEXT,
  log TEXT NOT NULL DEFAULT '[]',
  checked_at INTEGER,
  all_at INTEGER
);
