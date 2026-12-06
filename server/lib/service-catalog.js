// The organization's service catalog (AN4, suite contract 0.33.0): one file in one of the workspace's tracked repos
// (migration 053, `service_catalogs`), chosen by an admin in Settings → GitHub. After each sync of that repo
// (deployment-sync.js syncRepo()) the worker reads the newest commit that touched the file on the default branch;
// unchanged = one GitHub request. The file goes through the flags files' isolated parser and limits
// (parseDocumentFile()), the pinned schema and the reference rules (lib/service-catalog-model.js). A bad file or a
// GitHub failure is recorded and keeps the last valid catalog; a rate limit is rethrown like elsewhere. Part of the
// core, not of the pdi layer: it replaces the hand-set `tracked_repos.service_role` where it names a repo.
const { withScope } = require('./scope');
const { assertAdmin } = require('./tenants');
const { recordAuditEvent } = require('./audit-log');
const { githubGet, GitHubApiError, GitHubRateLimitError } = require('./github-app');
const { fileText, MAX_FILE_BYTES } = require('./work-items');
const { parseDocumentFile, formatFromName, FlagFileError } = require('./flag-file-parser');
const { ServiceCatalogError, checkCatalog } = require('./service-catalog-model');
const SERVICE_CATALOG_SCHEMA = require('../schemas/service-catalog.v0.33.0.schema.json');

const ERROR_MAX = 1000;

/**
 * The workspace's catalog source and the last valid catalog; null when no admin chose one.
 *
 * @param {import('pg').PoolClient} client inside withScope()
 * @param {string} tenantId
 * @returns {Promise<{ repoId: number, fullName: string, path: string, ref: string|null, catalog: object|null, error: string|null, readAt: Date|null }|null>}
 */
async function readServiceCatalog(client, tenantId) {
    const { rows: [row] } = await client.query(
        `SELECT c.repo_id, r.full_name, c.path, c.ref, c.catalog, c.error, c.read_at
         FROM service_catalogs c JOIN tracked_repos r ON r.tenant_id = c.tenant_id AND r.repo_id = c.repo_id
         WHERE c.tenant_id = $1`,
        [tenantId]
    );
    if (!row) return null;
    return { repoId: Number(row.repo_id), fullName: row.full_name, path: row.path, ref: row.ref, catalog: row.catalog, error: row.error, readAt: row.read_at };
}

/**
 * Reads the catalog file again when its newest commit moved since the last read (or the workspace's suite
 * organization no longer matches the stored catalog). Only for the repo the catalog lives in; never fails the sync.
 *
 * @param {{ pool: import('pg').Pool, token: string, tenantId: string, repo: { repoId: number, fullName: string }, fetch?: typeof fetch, log?: Function }} input
 * @returns {Promise<{ skipped: true }|{ unchanged: true }|{ read: number }|{ error: string }>} read: the catalog's services
 * @throws {GitHubRateLimitError}
 */
async function refreshServiceCatalog({ pool, token, tenantId, repo, fetch: fetchFn = fetch, log = () => {} }) {
    const { repoId, fullName } = repo;
    const stored = await withScope(pool, { tenantId }, async (client) => (await client.query(
        `SELECT c.path, c.ref, c.catalog->>'organization' AS organization, t.suite_organization
         FROM service_catalogs c JOIN tenants t ON t.id = c.tenant_id WHERE c.tenant_id = $1 AND c.repo_id = $2`,
        [tenantId, repoId]
    )).rows[0]);
    if (!stored) return { skipped: true };
    const linked = stored.suite_organization || null;
    const record = (fields) => withScope(pool, { tenantId }, (client) => client.query(
        `UPDATE service_catalogs SET ref = $3, error = $4,
             catalog = CASE WHEN $5 THEN $6::jsonb ELSE catalog END, read_at = CASE WHEN $5 THEN now() ELSE read_at END
         WHERE tenant_id = $1 AND repo_id = $2`,
        [tenantId, repoId, fields.ref, fields.error, fields.replace, fields.catalog === undefined ? null : JSON.stringify(fields.catalog)]
    ));
    const fail = async (ref, message, { drop = false } = {}) => {
        const error = message.slice(0, ERROR_MAX);
        // A catalog of another organization is not this workspace's: it goes, unlike a broken file, which keeps the last good one.
        await record({ ref, error, replace: drop, catalog: null });
        log(`${fullName}: service catalog: ${error}`, { level: 'warn', tenantId, repo: fullName });
        return { error };
    };

    let ref;
    let text;
    try {
        const newest = await githubGet({ token, path: `/repos/${fullName}/commits?path=${encodeURIComponent(stored.path)}&per_page=1`, fetch: fetchFn });
        ref = Array.isArray(newest) && typeof newest[0]?.sha === 'string' && /^[0-9a-f]{40}$/.test(newest[0].sha) ? newest[0].sha : null;
        const orgStillMatches = !linked || !stored.organization || stored.organization === linked;
        if (ref && ref === stored.ref && orgStillMatches) return { unchanged: true };
        if (!ref) return fail(null, `${stored.path}: no such file on the default branch`);
        text = await fileText({ token, fullName, path: stored.path, ref, fetch: fetchFn });
        if (text === null) return fail(ref, `${stored.path}: not a file, or larger than ${MAX_FILE_BYTES / 1024} KB`);
    } catch (err) {
        if (err instanceof GitHubRateLimitError || !(err instanceof GitHubApiError)) throw err;
        return fail(stored.ref, `${stored.path}: could not be read (${err.message})`);
    }

    let catalog;
    try {
        const doc = await parseDocumentFile({ text, fileName: stored.path, format: formatFromName(stored.path) === 'json' ? 'json' : 'yaml' });
        catalog = checkCatalog(doc, { schema: SERVICE_CATALOG_SCHEMA, organization: linked });
    } catch (err) {
        if (err instanceof FlagFileError) return fail(ref, err.message);
        if (err instanceof ServiceCatalogError) return fail(ref, `${stored.path}: ${err.message}`, { drop: /^organization: /.test(err.message) });
        throw err;
    }
    await record({ ref, error: null, replace: true, catalog });
    return { read: catalog.services.length };
}

/**
 * Chooses the file the workspace's catalog is read from. A new repo or path is read at the repo's next sync (the
 * caller queues it); the last valid catalog stays until then. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number, path: string }} input
 * @returns {Promise<{ repoId: number, fullName: string, path: string }|null>} null if the repo isn't tracked
 */
async function setServiceCatalogSource(pool, { tenantId, actorUserId, repoId, path }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: [repo] } = await client.query('SELECT full_name FROM tracked_repos WHERE tenant_id = $1 AND repo_id = $2', [tenantId, repoId]);
        if (!repo) return null;
        await client.query(
            `INSERT INTO service_catalogs (tenant_id, repo_id, path) VALUES ($1, $2, $3)
             ON CONFLICT (tenant_id) DO UPDATE SET repo_id = EXCLUDED.repo_id, path = EXCLUDED.path, ref = NULL, error = NULL, updated_at = now()`,
            [tenantId, repoId, path]
        );
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'service_catalog_set', subject: `${repo.full_name}: ${path}` });
        return { repoId, fullName: repo.full_name, path };
    });
}

/**
 * Stops reading the catalog and forgets it: repos go back to their hand-set roles. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string }} input
 * @returns {Promise<boolean>} false if there was none
 */
async function removeServiceCatalogSource(pool, { tenantId, actorUserId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: [row] } = await client.query(
            `DELETE FROM service_catalogs c USING tracked_repos r
             WHERE c.tenant_id = $1 AND r.tenant_id = c.tenant_id AND r.repo_id = c.repo_id RETURNING r.full_name, c.path`,
            [tenantId]
        );
        if (!row) return false;
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'service_catalog_removed', subject: `${row.full_name}: ${row.path}` });
        return true;
    });
}

module.exports = { readServiceCatalog, refreshServiceCatalog, setServiceCatalogSource, removeServiceCatalogSource, SERVICE_CATALOG_SCHEMA };
