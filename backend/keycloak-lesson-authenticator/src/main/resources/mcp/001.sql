CREATE TABLE hs_mcp_token (
    id UUID PRIMARY KEY, binding VARCHAR(200) NOT NULL, owner_id VARCHAR(255) NOT NULL,
    label VARCHAR(100) NOT NULL, permissions VARCHAR(256) NOT NULL,
    verifier VARCHAR(64) NOT NULL, key_version VARCHAR(40) NOT NULL,
    issued BIGINT NOT NULL, expires BIGINT NOT NULL, revoked BIGINT, last_used BIGINT,
    version BIGINT NOT NULL DEFAULT 1
);
CREATE INDEX hs_mcp_owner ON hs_mcp_token (binding, owner_id);
CREATE TABLE hs_mcp_command (
    binding VARCHAR(200) NOT NULL, command_id UUID NOT NULL, actor VARCHAR(255) NOT NULL,
    operation VARCHAR(16) NOT NULL, token_id UUID NOT NULL, digest VARCHAR(64) NOT NULL,
    created BIGINT NOT NULL, PRIMARY KEY(binding,command_id)
);
