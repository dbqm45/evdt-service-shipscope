// The suite's connections summary (pinned contract 0.33.0, schemas/connections-summary.v0.33.0.schema.json): what the
// suite's Admin Console reads with GET /api/suite/connections?organization=<alias> to show, per tool, whether the
// workspaces linked to that organization (tenants.suite_organization) are connected to GitHub and Jira. ShipScope owns
// its connections and works alone (decision DS2); this answer is an add-on, there only with SUITE_CONNECTIONS_SECRET.
// It never carries a token, an installation id, an address, an e-mail, a tenant id or text from GitHub or Atlassian.
const crypto = require('crypto');
const { withScope } = require('./scope');
const { JIRA_REVOKED_MESSAGE, JIRA_UNREADABLE_MESSAGE } = require('./jira-connections');

const SIGNATURE_WINDOW_SECONDS = 300;
const ORGANIZATION_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CONNECTED_BY_MAX = 120;
// The worst state wins when several workspaces have the same tool.
const STATE_RANK = { connected: 0, error: 1, expired: 2 };

/** A request without a valid X-DI-Timestamp / X-DI-Signature pair: 401. */
class SuiteSignatureError extends Error {
    constructor() {
        super('Missing or invalid suite signature');
    }
}

/**
 * Checks the console's signature: `X-DI-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<path with query>")>`,
 * the timestamp in Unix seconds within 5 minutes of `nowMs`, the path exactly as received. Constant-time compare.
 *
 * @param {{ secret: string, timestamp: unknown, signature: unknown, pathWithQuery: string, nowMs?: number }} input
 * @returns {boolean}
 */
function suiteSignatureValid({ secret, timestamp, signature, pathWithQuery, nowMs = Date.now() }) {
    if (typeof timestamp !== 'string' || !/^[0-9]{1,12}$/.test(timestamp)) return false;
    if (Math.abs(nowMs / 1000 - Number(timestamp)) > SIGNATURE_WINDOW_SECONDS) return false;
    if (typeof signature !== 'string') return false;
    const expected = Buffer.from(`v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${pathWithQuery}`).digest('hex')}`);
    const given = Buffer.from(signature);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** `2026-12-01T10:00:00Z`: the contract's date-time, without milliseconds. */
function contractTime(value) {
    return new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * One workspace's GitHub connection as stored, or null without an installation.
 *
 * @typedef {{ installations: number, connectedAt: Date, connectedBy: string|null, repos: number, failedRepos: number, lastFetchAt: Date|null }} GitHubRow
 * @typedef {{ connectedAt: Date, connectedBy: string|null, boards: number, lastError: string|null, lastFetchAt: Date|null }} JiraRow
 */

/**
 * The contract's entry for one tool over the linked workspaces' rows (pure). `null` rows are workspaces without it.
 *
 * @param {'github'|'jira'} tool
 * @param {Array<{ state: 'connected'|'error'|'expired', error?: string, count: number, connectedAt: Date, connectedBy: string|null, lastFetchAt: Date|null }|null>} places
 * @returns {{ tool: string, state: string, scope?: { count: number, unit: string }, connected_by?: string, connected_at?: string, last_fetch_at?: string, error?: string, places: number }}
 */
function toolEntry(tool, places) {
    const present = places.filter(Boolean);
    if (!present.length) return { tool, state: 'not_connected', places: 0 };
    const worst = present.reduce((a, b) => (STATE_RANK[b.state] > STATE_RANK[a.state] ? b : a));
    const first = present.reduce((a, b) => (b.connectedAt < a.connectedAt ? b : a));
    const fetched = present.map((p) => p.lastFetchAt).filter(Boolean).sort((a, b) => b - a)[0];
    const entry = {
        tool,
        state: worst.state,
        scope: { count: present.reduce((n, p) => n + p.count, 0), unit: tool === 'github' ? 'repositories' : 'boards' },
    };
    if (first.connectedBy) entry.connected_by = first.connectedBy.slice(0, CONNECTED_BY_MAX);
    entry.connected_at = contractTime(first.connectedAt);
    if (fetched) entry.last_fetch_at = contractTime(fetched);
    if (worst.error) entry.error = worst.error.slice(0, 200);
    entry.places = present.length;
    return entry;
}

/**
 * GitHub in one workspace: connected while every tracked repo's last sync worked, else `error` with a fixed phrase (the
 * stored error can quote GitHub). A rate limit pauses syncs on its own and is not reported (lib/rate-limit.js).
 *
 * @param {GitHubRow|null} row
 */
function githubPlace(row) {
    if (!row) return null;
    const failed = row.failedRepos > 0;
    return {
        state: failed ? 'error' : 'connected',
        ...(failed ? { error: `Last sync failed for ${row.failedRepos} of ${row.repos} repositories` } : {}),
        count: row.repos, connectedAt: row.connectedAt, connectedBy: row.connectedBy, lastFetchAt: row.lastFetchAt,
    };
}

/**
 * Jira in one workspace: `expired` when the grant no longer works (our own messages), `error` with a fixed phrase for
 * any other recorded failure (it can quote Atlassian), else connected.
 *
 * @param {JiraRow|null} row
 */
function jiraPlace(row) {
    if (!row) return null;
    const expired = row.lastError === JIRA_REVOKED_MESSAGE || row.lastError === JIRA_UNREADABLE_MESSAGE;
    const state = !row.lastError ? 'connected' : expired ? 'expired' : 'error';
    return {
        state,
        ...(state === 'expired' ? { error: row.lastError } : state === 'error' ? { error: 'Last Jira sync failed' } : {}),
        count: row.boards, connectedAt: row.connectedAt, connectedBy: row.connectedBy, lastFetchAt: row.lastFetchAt,
    };
}

/**
 * Reads one workspace's GitHub and Jira connections inside its own scope (RLS applies as for any tenant read).
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string }} input
 * @returns {Promise<{ github: GitHubRow|null, jira: JiraRow|null }>}
 */
async function readWorkspaceConnections(pool, { tenantId }) {
    return withScope(pool, { tenantId }, async (client) => {
        const { rows: [gh] } = await client.query(
            `SELECT (SELECT count(*)::int FROM github_installations WHERE tenant_id = $1) AS installations,
                    first.created_at AS connected_at, COALESCE(u.github_login, u.display_name) AS connected_by,
                    (SELECT count(*)::int FROM tracked_repos WHERE tenant_id = $1) AS repos,
                    (SELECT count(*)::int FROM tracked_repos WHERE tenant_id = $1 AND last_sync_error IS NOT NULL) AS failed_repos,
                    (SELECT max(last_synced_at) FROM tracked_repos WHERE tenant_id = $1) AS last_fetch_at
               FROM (SELECT created_at, created_by FROM github_installations WHERE tenant_id = $1 ORDER BY created_at LIMIT 1) first
               LEFT JOIN users u ON u.id = first.created_by`,
            [tenantId]
        );
        const { rows: [jira] } = await client.query(
            `SELECT c.connected_at, c.last_synced_at, c.last_error, COALESCE(u.github_login, u.display_name) AS connected_by,
                    (SELECT count(*)::int FROM jira_boards b WHERE b.tenant_id = c.tenant_id) AS boards
               FROM jira_connections c LEFT JOIN users u ON u.id = c.connected_by WHERE c.tenant_id = $1`,
            [tenantId]
        );
        return {
            github: gh ? {
                installations: gh.installations, connectedAt: gh.connected_at, connectedBy: gh.connected_by,
                repos: gh.repos, failedRepos: gh.failed_repos, lastFetchAt: gh.last_fetch_at,
            } : null,
            jira: jira ? {
                connectedAt: jira.connected_at, connectedBy: jira.connected_by, boards: jira.boards,
                lastError: jira.last_error, lastFetchAt: jira.last_synced_at,
            } : null,
        };
    });
}

/**
 * The contract's answer for an organization: one entry per tool this server offers (`tools`) or a linked workspace
 * has, `connections: []` when no workspace is linked to it. `tenants` has no RLS, so finding the linked workspaces
 * reads without a scope; each workspace's connections are then read inside its own (readWorkspaceConnections()).
 *
 * @param {import('pg').Pool} pool
 * @param {{ organization: string, app: string, tools: { github: boolean, jira: boolean }, now?: Date }} input
 * @returns {Promise<{ app: string, organization: string, generated_at: string, connections: object[] }>}
 */
async function suiteConnections(pool, { organization, app, tools, now = new Date() }) {
    if (!ORGANIZATION_PATTERN.test(organization)) throw new Error('invalid organization');
    const { rows: tenants } = await pool.query('SELECT id FROM tenants WHERE suite_organization = $1 ORDER BY created_at', [organization]);
    const workspaces = [];
    for (const { id } of tenants) workspaces.push(await readWorkspaceConnections(pool, { tenantId: id }));
    const connections = [];
    if (workspaces.length) {
        const github = workspaces.map((w) => githubPlace(w.github));
        const jira = workspaces.map((w) => jiraPlace(w.jira));
        if (tools.github || github.some(Boolean)) connections.push(toolEntry('github', github));
        if (tools.jira || jira.some(Boolean)) connections.push(toolEntry('jira', jira));
    }
    return { app, organization, generated_at: contractTime(now), connections };
}

module.exports = { SuiteSignatureError, suiteSignatureValid, suiteConnections, toolEntry, githubPlace, jiraPlace, ORGANIZATION_PATTERN, SIGNATURE_WINDOW_SECONDS };
