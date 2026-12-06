-- The organization's service catalog (AN4, suite contract 0.33.0, `service-catalog.schema.json`): service → owner and
-- deputy → dependencies → repositories, kept as one file in one of the workspace's tracked repos (default
-- `service-catalog.yaml`). The worker reads it at the newest commit that touched the file (lib/service-catalog.js);
-- the dashboard takes each repo's kind (frontend/backend) from it instead of tracked_repos.service_role, which stays
-- for repos the catalog does not name.
CREATE TABLE service_catalogs (
    tenant_id uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    repo_id bigint NOT NULL,
    path text NOT NULL CHECK (length(path) BETWEEN 1 AND 300),
    ref text,                 -- the commit of the file last read; null = read it at the next sync
    catalog jsonb,            -- the last valid catalog; a bad file never replaces it
    error text,               -- why the file at `ref` was not taken, shown in Settings → GitHub
    read_at timestamptz,      -- when `catalog` was last taken
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- Untracking the catalog's repo removes the catalog.
    FOREIGN KEY (tenant_id, repo_id) REFERENCES tracked_repos (tenant_id, repo_id) ON DELETE CASCADE
);

ALTER TABLE service_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_catalogs FORCE ROW LEVEL SECURITY;
CREATE POLICY service_catalogs_tenant_all ON service_catalogs
    FOR ALL
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
