CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  secret_hash TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('code','access')),
  key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  callback_url TEXT NOT NULL,
  pkce_challenge TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  used_at_ms INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS mcp_oauth_grants_expiry ON mcp_oauth_grants(expires_at_ms);
