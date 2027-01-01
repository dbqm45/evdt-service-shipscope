'use strict';

const { withScope, RLS_TABLES } = require('./scope');
const { removeJiraWebhooks } = require('./jira-sync');

/**
 * Deleting a suite organization's data in DI Release (dbqm45/pdi docs/plan-usuwanie-organizacji.md, step 2). Only the
 * suite's operator runs it, through server/scripts/delete-organization.js, after DI Identity froze the organization
 * (`org freeze`, so no sign-in carries it any more) and before DI Identity deletes it. No route does.
 *
 * The workspace linked to the organization (`tenants.suite_organization`, unique) goes as `DELETE /tenants/:tenantId`
 * takes it: its Jira webhook removed on Atlassian's side first (best effort), then every table by the cascade from
 * `tenants`, without the admin check and the name typed back. Then the people signed in through the suite
 * (`users.suite_sub`) who were its members and are in no other workspace now: their accounts, and with them their
 * sessions (decision 3). GitHub accounts stay, as after `DELETE /tenants/:tenantId`; the GitHub App stays installed on
 * GitHub, uninstalling it is the company's step. The default organization is refused (decision 4); a dry run only
 * counts; running it again after it finished finds nothing to do.
 */

const ALIAS = /^[a-z0-9][a-z0-9._-]{0,62}$/;

class RemovalRefusedError extends Error {}

/**
 * @param {import('pg').Pool} pool
 * @param {{ alias: string, dryRun?: boolean, confirm?: string, defaultOrganization?: string, atlassian?: object|null, fetch?: typeof fetch }} input
 * @returns {Promise<{ alias: string, dryRun: boolean, workspaces: number, rows: Record<string, number>, jiraWebhooks: number, people: number, peopleKept: number }>}
 * @throws {RemovalRefusedError}
 */
async function deleteOrganization(pool, { alias, dryRun = false, confirm, defaultOrganization, atlassian = null, fetch: fetchFn = fetch }) {
    if (!ALIAS.test(alias || '')) throw new RemovalRefusedError('the organization alias is lowercase letters, digits, dot, dash and underscore');
    if (!defaultOrganization) throw new RemovalRefusedError('SUITE_ORGANIZATION is not set: the default organization must be known to refuse it');
    if (alias === defaultOrganization) throw new RemovalRefusedError(`${alias} is the default organization (SUITE_ORGANIZATION): it is never deleted`);
    if (!dryRun && confirm !== alias) throw new RemovalRefusedError(`--confirm must repeat the alias: --confirm ${alias}`);

    const { rows: tenants } = await pool.query('SELECT id FROM tenants WHERE suite_organization = $1', [alias]);
    const result = { alias, dryRun, workspaces: tenants.length, rows: {}, jiraWebhooks: 0, people: 0, peopleKept: 0 };
    const members = new Set();
    for (const { id: tenantId } of tenants) {
        await withScope(pool, { tenantId }, async (client) => {
            for (const table of RLS_TABLES) {
                const { rows: [row] } = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId]);
                result.rows[table] = (result.rows[table] || 0) + row.n;
            }
            const { rows } = await client.query(
                'SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND u.suite_sub IS NOT NULL', [tenantId]
            );
            for (const r of rows) members.add(r.id);
        });
    }
    // Only the workspace's own members are judged. One who signed in after the freeze already lost the membership
    // (lib/suite-members.js) and keeps an empty account: a name and a sub that DI Identity's `org delete` makes unusable.
    const keep = async (userId, exceptTenants) => withScope(pool, { userId }, async (client) => {
        const { rows: [row] } = await client.query('SELECT count(*)::int AS n FROM memberships WHERE user_id = $1 AND NOT (tenant_id = ANY($2::uuid[]))', [userId, exceptTenants]);
        return row.n > 0;
    });
    const ids = tenants.map((t) => t.id);
    const remove = [];
    for (const userId of members) {
        if (await keep(userId, ids)) result.peopleKept++;
        else remove.push(userId);
    }
    result.people = remove.length;
    if (dryRun) return result;

    for (const tenantId of ids) {
        if (atlassian && await removeJiraWebhooks(pool, { tenantId, atlassian, fetch: fetchFn })) result.jiraWebhooks++;
        await withScope(pool, { tenantId }, (client) => client.query('DELETE FROM tenants WHERE id = $1', [tenantId]));
        // Queued work naming the workspace (non-RLS, no tenant data) would only fail in the worker.
        await pool.query("DELETE FROM sync_requests WHERE external_key = $1 OR external_key LIKE $1 || '/%'", [tenantId]);
    }
    for (const userId of remove) {
        // Checked again: a membership taken meanwhile keeps the account.
        if (await keep(userId, [])) {
            result.people--;
            result.peopleKept++;
            continue;
        }
        await pool.query('DELETE FROM users WHERE id = $1 AND suite_sub IS NOT NULL', [userId]);
    }
    return result;
}

module.exports = { deleteOrganization, RemovalRefusedError };
