CREATE TABLE IF NOT EXISTS builda_restore_previews (
  owner_id TEXT PRIMARY KEY,
  update_id BIGINT NOT NULL,
  staged_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  token UUID,
  expires_at TIMESTAMPTZ,
  archive TEXT
);
