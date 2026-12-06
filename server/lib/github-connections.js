const { withScope } = require('./scope');
const { assertAdmin, roleOf, TenantNotFoundError } = require('./tenants');
const { recordAuditEvent } = require('./audit-log');
const { readServiceCatalog } = require('./service-catalog');
const { servicesOfRepo, repoRole } = require('./service-catalog-model');

/** No installation with that id is linked to this tenant (or the repo isn't tracked). */
class InstallationNotFoundError extends Error {}
/** The installation is already linked to another tenant. */
class InstallationTakenError extends Error {}

function toInstallation(row) {
    return { installationId: Number(row.installation_id), accountLogin: row.account_login, accountType: row.account_type };
}

/**
 * Links a GitHub App installation to a tenant. Admins only. Re-linking an installation the tenant already
 * has is a no-op that refreshes the account login (the "Configure" flow on GitHub comes back here too).
 * The caller must already have verified that this user can access the installation on GitHub.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, installation: { installationId: number, accountLogin: string, accountType: string } }} input
 * @returns {Promise<{ installationId: number, accountLogin: string, accountType: string }>}
 * @throws {TenantNotFoundError|import('./tenants').ForbiddenError|InstallationTakenError}
 */
async function linkInstallation(pool, { tenantId, actorUserId, installation }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: existing } = await client.query(
            `UPDATE github_installations SET account_login = $3, account_type = $4
             WHERE tenant_id = $1 AND installation_id = $2
             RETURNING installation_id, account_login, account_type`,
            [tenantId, installation.installationId, installation.accountLogin, installation.accountType]
        );
        if (existing.length) return toInstallation(existing[0]);
        try {
            const { rows } = await client.query(
                `INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type, created_by)
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING installation_id, account_login, account_type`,
                [tenantId, installation.installationId, installation.accountLogin, installation.accountType, actorUserId]
            );
            await recordAuditEvent(client, { tenantId, actorUserId, kind: 'github_linked', subject: installation.accountLogin });
            return toInstallation(rows[0]);
        } catch (err) {
            // The unique constraint holds across tenants even though RLS hides the other tenant's row.
            if (err.code === '23505') throw new InstallationTakenError('This GitHub installation is already connected to another tenant', { cause: err });
            throw err;
        }
    });
}

/**
 * A tenant's linked installations and tracked repos. Any member may read them.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string }} input
 * @returns {Promise<{ installations: Array<{ installationId: number, accountLogin: string, accountType: string }>, repos: Array<{ repoId: number, fullName: string, installationId: number, lastSyncedAt: Date|null, lastSyncError: string|null, workItemsError: string|null, rateLimitedUntil: Date|null, deployments: number, versionFile: string|null, flagStance: 'unknown'|'none', serviceRole: 'frontend'|'backend'|null, catalog: null|{ services: object[], role: 'frontend'|'backend'|null, reason?: string }, envMap: Record<string, string>, seenEnvironments: string[], driftIgnorePaths: string[] }>, serviceCatalog: null|{ repoId: number, fullName: string, path: string, ref: string|null, error: string|null, readAt: Date|null, organization: string|null, updatedAt: string|null, services: number } }>}
 */
async function listConnections(pool, { tenantId, actorUserId }) {
    return withScope(pool, { tenantId }, async (client) => {
        if (!(await roleOf(client, { tenantId, userId: actorUserId }))) throw new TenantNotFoundError('Tenant not found');
        const { rows: installations } = await client.query(
            'SELECT installation_id, account_login, account_type FROM github_installations WHERE tenant_id = $1 ORDER BY created_at',
            [tenantId]
        );
        const { rows: repos } = await client.query(
            `SELECT r.repo_id, r.full_name, r.installation_id, r.last_synced_at, r.last_sync_error, r.work_items_error, r.version_file, r.drift_ignore_paths, r.flag_stance, r.service_role, r.env_map, r.seen_environments,
                    CASE WHEN i.rate_limited_until > now() THEN i.rate_limited_until END AS rate_limited_until,
                    (SELECT count(*) FROM deployments d WHERE d.tenant_id = r.tenant_id AND d.repo_id = r.repo_id)::int AS deployments
             FROM tracked_repos r
             LEFT JOIN github_installations i ON i.tenant_id = r.tenant_id AND i.installation_id = r.installation_id
             WHERE r.tenant_id = $1 ORDER BY r.full_name`,
            [tenantId]
        );
        const source = await readServiceCatalog(client, tenantId);
        const catalog = source ? source.catalog : null;
        const catalogOf = (fullName) => {
            const services = servicesOfRepo(catalog, fullName);
            if (!services.length) return null;
            const { role, reason } = repoRole(services, null);
            return { services, role, ...(reason && { reason }) };
        };
        return {
            installations: installations.map(toInstallation),
            // AN4: where the catalog is read from and what was read (lib/service-catalog.js); null = none chosen.
            serviceCatalog: source && {
                repoId: source.repoId, fullName: source.fullName, path: source.path, ref: source.ref, error: source.error, readAt: source.readAt,
                organization: catalog ? catalog.organization : null, updatedAt: catalog ? catalog.updated_at : null, services: catalog ? catalog.services.length : 0,
            },
            repos: repos.map((r) => ({
                repoId: Number(r.repo_id),
                fullName: r.full_name,
                installationId: Number(r.installation_id),
                lastSyncedAt: r.last_synced_at,
                lastSyncError: r.last_sync_error,
                // F1: what could not be read in docs/project/changes (lib/work-items.js), else null.
                workItemsError: r.work_items_error,
                rateLimitedUntil: r.rate_limited_until,
                deployments: r.deployments,
                versionFile: r.version_file,
                flagStance: r.flag_stance,
                serviceRole: r.service_role,
                // AN4: the catalog's services in this repo and the role they give it (wins over serviceRole), else null.
                catalog: catalogOf(r.full_name),
                envMap: r.env_map,
                seenEnvironments: r.seen_environments,
                driftIgnorePaths: r.drift_ignore_paths,
            })),
        };
    });
}

/**
 * Admin check plus "is this installation linked to this tenant", before any call to GitHub on its behalf.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, installationId: number }} input
 * @returns {Promise<Set<number>>} ids of the repos this tenant tracks from that installation
 * @throws {InstallationNotFoundError}
 */
async function trackedRepoIdsForAdmin(pool, { tenantId, actorUserId, installationId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query(
            'SELECT 1 FROM github_installations WHERE tenant_id = $1 AND installation_id = $2',
            [tenantId, installationId]
        );
        if (!rows.length) throw new InstallationNotFoundError('No such installation in this tenant');
        const { rows: tracked } = await client.query(
            'SELECT repo_id FROM tracked_repos WHERE tenant_id = $1 AND installation_id = $2',
            [tenantId, installationId]
        );
        return new Set(tracked.map((r) => Number(r.repo_id)));
    });
}

/**
 * Starts tracking a repo. Admins only; the caller must have checked the repo belongs to the installation
 * (listed by GitHub for it). Idempotent.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, installationId: number, repo: { id: number, fullName: string } }} input
 * @returns {Promise<{ repoId: number, fullName: string, installationId: number }>}
 */
async function trackRepo(pool, { tenantId, actorUserId, installationId, repo }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        await client.query(
            `INSERT INTO tracked_repos (tenant_id, repo_id, installation_id, full_name) VALUES ($1, $2, $3, $4)
             ON CONFLICT (tenant_id, repo_id) DO UPDATE SET full_name = EXCLUDED.full_name, installation_id = EXCLUDED.installation_id`,
            [tenantId, repo.id, installationId, repo.fullName]
        );
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_tracked', subject: repo.fullName });
        return { repoId: repo.id, fullName: repo.fullName, installationId };
    });
}

/**
 * Stops tracking a repo. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number }} input
 * @returns {Promise<boolean>} false if it wasn't tracked
 */
async function untrackRepo(pool, { tenantId, actorUserId, repoId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query('DELETE FROM tracked_repos WHERE tenant_id = $1 AND repo_id = $2 RETURNING full_name', [tenantId, repoId]);
        await client.query('DELETE FROM flag_source_repos WHERE tenant_id = $1 AND repo_id = $2', [tenantId, repoId]);
        if (rows.length) await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_untracked', subject: rows[0].full_name });
        return rows.length === 1;
    });
}

/**
 * Reads a tracked repo's deployments again from the start (PRB-19): drops its stored deployments and their issue
 * history (`issue_deployments`), resets the cursor and the drift, in one transaction. The next sync rebuilds them from
 * GitHub with today's rules (up to the newest `maxPages` × 100 deployments); the caller queues that sync. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number }} input
 * @returns {Promise<{ repoId: number, removed: number }|null>} null if it isn't tracked
 */
async function resyncRepo(pool, { tenantId, actorUserId, repoId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: [repo] } = await client.query(
            `UPDATE tracked_repos SET deployments_cursor = 0, drift = '{}', last_sync_error = NULL
             WHERE tenant_id = $1 AND repo_id = $2 RETURNING full_name`,
            [tenantId, repoId]
        );
        if (!repo) return null;
        const { rowCount } = await client.query('DELETE FROM deployments WHERE tenant_id = $1 AND repo_id = $2', [tenantId, repoId]);
        await client.query('DELETE FROM issue_deployments WHERE tenant_id = $1 AND repo_id = $2', [tenantId, repoId]);
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_resynced', subject: repo.full_name });
        return { repoId, removed: rowCount };
    });
}

/**
 * A tracked repo's version/drift settings (`version_file`, `drift_ignore_paths`). Clears the stored drift, so the next sync recomputes it under the new settings. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number, versionFile: string|null, driftIgnorePaths: string[] }} input
 * @returns {Promise<{ repoId: number, versionFile: string|null, driftIgnorePaths: string[] }|null>} null if it isn't tracked
 */
async function updateRepoSettings(pool, { tenantId, actorUserId, repoId, versionFile, driftIgnorePaths }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query(
            `UPDATE tracked_repos SET version_file = $3, drift_ignore_paths = $4, drift = '{}'
             WHERE tenant_id = $1 AND repo_id = $2 RETURNING version_file, drift_ignore_paths, full_name`,
            [tenantId, repoId, versionFile, driftIgnorePaths]
        );
        if (!rows.length) return null;
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_settings_changed', subject: rows[0].full_name });
        return { repoId, versionFile: rows[0].version_file, driftIgnorePaths: rows[0].drift_ignore_paths };
    });
}

/**
 * A tracked repo's environment map (migration 022): GitHub environment name -> test, qa, prod or skip; names it
 * doesn't list keep the default rule. A changed map syncs the repo's deployments again from the start, so ones the
 * old map skipped are picked up; ones already stored keep their environment. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number, envMap: Record<string, 'test'|'qa'|'prod'|'skip'> }} input
 * @returns {Promise<{ repoId: number, envMap: Record<string, string>, resynced: boolean }|null>} null if it isn't tracked
 */
async function setRepoEnvironments(pool, { tenantId, actorUserId, repoId, envMap }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: [current] } = await client.query('SELECT env_map, full_name FROM tracked_repos WHERE tenant_id = $1 AND repo_id = $2 FOR UPDATE', [tenantId, repoId]);
        if (!current) return null;
        const sorted = (m) => JSON.stringify(Object.keys(m).sort().map((k) => [k.toLowerCase(), m[k]]));
        const changed = sorted(current.env_map || {}) !== sorted(envMap);
        await client.query(
            `UPDATE tracked_repos SET env_map = $3, deployments_cursor = CASE WHEN $4 THEN 0 ELSE deployments_cursor END
             WHERE tenant_id = $1 AND repo_id = $2`,
            [tenantId, repoId, envMap, changed]
        );
        if (changed) await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_environments_changed', subject: current.full_name });
        return { repoId, envMap, resynced: changed };
    });
}

/**
 * Records whether a tracked repo uses feature flags (`tracked_repos.flag_stance`). Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number, flagStance: 'unknown'|'none' }} input
 * @returns {Promise<{ repoId: number, flagStance: string }|null>} null if it isn't tracked
 */
async function setRepoFlagStance(pool, { tenantId, actorUserId, repoId, flagStance }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query('UPDATE tracked_repos SET flag_stance = $3 WHERE tenant_id = $1 AND repo_id = $2 RETURNING full_name', [tenantId, repoId, flagStance]);
        if (!rows.length) return null;
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_flag_stance_changed', subject: `${rows[0].full_name}: ${flagStance === 'none' ? 'no flags' : 'not said'}` });
        return { repoId, flagStance };
    });
}

/**
 * Records a tracked repo's role, frontend or backend (`tracked_repos.service_role`; null = not said), for the
 * dashboard's "FE on, BE off" warning. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, repoId: number, serviceRole: 'frontend'|'backend'|null }} input
 * @returns {Promise<{ repoId: number, serviceRole: string|null }|null>} null if it isn't tracked
 */
async function setRepoServiceRole(pool, { tenantId, actorUserId, repoId, serviceRole }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query('UPDATE tracked_repos SET service_role = $3 WHERE tenant_id = $1 AND repo_id = $2 RETURNING full_name', [tenantId, repoId, serviceRole]);
        if (!rows.length) return null;
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'repo_role_changed', subject: `${rows[0].full_name}: ${serviceRole || 'not said'}` });
        return { repoId, serviceRole };
    });
}

/**
 * Unlinks an installation from the tenant (and stops tracking its repos). It stays installed on GitHub;
 * uninstalling is the organization's own action there. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, installationId: number }} input
 * @returns {Promise<boolean>} false if it wasn't linked to this tenant
 */
async function unlinkInstallation(pool, { tenantId, actorUserId, installationId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query(
            'DELETE FROM github_installations WHERE tenant_id = $1 AND installation_id = $2 RETURNING account_login',
            [tenantId, installationId]
        );
        if (rows.length) await recordAuditEvent(client, { tenantId, actorUserId, kind: 'github_unlinked', subject: rows[0].account_login });
        return rows.length === 1;
    });
}

module.exports = {
    linkInstallation,
    listConnections,
    trackedRepoIdsForAdmin,
    trackRepo,
    untrackRepo, resyncRepo,
    updateRepoSettings,
    setRepoFlagStance, setRepoServiceRole,
    setRepoEnvironments,
    unlinkInstallation,
    InstallationNotFoundError,
    InstallationTakenError,
};
