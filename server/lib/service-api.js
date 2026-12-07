// Service API (F5 of the pdi one-flow plan, design-docs/F5-API-PLAN.pl.md): read-only tokens per workspace for other
// services (pdi, tf, a CI script), an item's status per environment and the PROD metrics per day. Status and lead
// time come from the dashboard's own scripts (lib/release-status.js), so they say exactly what the dashboard shows.
const crypto = require('crypto');
const { withScope, setScope } = require('./scope');
const { assertAdmin } = require('./tenants');
const { recordAuditEvent } = require('./audit-log');
const { readDashboardData } = require('./dashboard-data');
const { readWorkItems } = require('./work-items');
const { workItemIssues, WORK_ITEM_KEY } = require('./work-items-model');
const { pdiLayer } = require('./pdi-layer');
const { itemStatus, itemStatuses, leadTimes, releasePlan, flagsView, environmentsView } = require('./release-status');
const { flowTimes, flowSummary } = require('./flow-model');
const { distinctDeployments } = require('./metrics-model');

const TOKEN_PREFIX = 'shps_';
const TOKEN_PATTERN = /^shps_[A-Za-z0-9_-]{43}$/;
const MAX_TOKENS = 10;
const DEFAULT_LIFETIME_DAYS = 365;
const MAX_LIFETIME_DAYS = 730;
const DEFAULT_RANGE_DAYS = 90;
const MAX_RANGE_DAYS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400_000;
const CSV_COLUMNS = ['date', 'deployments', 'failed_deployments', 'rollbacks', 'lead_time_days_median', 'lead_time_count'];

class ServiceTokenError extends Error {}
class ServiceAuthError extends Error {}
class ServiceRequestError extends Error {}
class ServiceNotFoundError extends Error {}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Creates a token; it is returned once and only its hash is stored. Admins only; audited (the name, never the token).
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, name: string, lifetimeDays?: number|null, now?: Date }} input
 * @returns {Promise<{ id: string, name: string, token: string, expiresAt: string|null }>}
 * @throws {ServiceTokenError} a bad name or lifetime, or the limit reached
 */
async function createServiceToken(pool, { tenantId, actorUserId, name, lifetimeDays = DEFAULT_LIFETIME_DAYS, now = new Date() }) {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean || clean.length > 100) throw new ServiceTokenError('A token needs a name of 1–100 characters');
    if (lifetimeDays !== null && (!Number.isInteger(lifetimeDays) || lifetimeDays < 1 || lifetimeDays > MAX_LIFETIME_DAYS)) {
        throw new ServiceTokenError(`A token lives 1–${MAX_LIFETIME_DAYS} days, or without end (null)`);
    }
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        return insertServiceToken(client, { tenantId, actorUserId, name: clean, lifetimeDays, now });
    });
}

/**
 * Inside withScope, the admin already checked: a new token, its hash stored, audited. Also used by the pdi connection
 * (lib/pdi-connection.js), which creates its token in the same transaction.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, actorUserId: string, name: string, lifetimeDays: number|null, now: Date }} input
 * @returns {Promise<{ id: string, name: string, token: string, expiresAt: string|null }>}
 * @throws {ServiceTokenError} the limit reached
 */
async function insertServiceToken(client, { tenantId, actorUserId, name, lifetimeDays, now }) {
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const expiresAt = lifetimeDays === null ? null : new Date(now.getTime() + lifetimeDays * DAY_MS);
    const { rows: [{ n }] } = await client.query('SELECT count(*)::int AS n FROM service_tokens WHERE tenant_id = $1', [tenantId]);
    if (n >= MAX_TOKENS) throw new ServiceTokenError(`A workspace has at most ${MAX_TOKENS} service tokens`);
    const { rows: [row] } = await client.query(
        'INSERT INTO service_tokens (tenant_id, name, token_hash, created_by, expires_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [tenantId, name, hashToken(token), actorUserId, expiresAt]
    );
    await recordAuditEvent(client, { tenantId, actorUserId, kind: 'service_token_created', subject: name });
    return { id: row.id, name, token, expiresAt: expiresAt && expiresAt.toISOString() };
}

/**
 * The workspace's tokens, without the token. Admins only.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string }} input
 * @returns {Promise<Array<{ id: string, name: string, createdAt: string, expiresAt: string|null, lastUsedAt: string|null }>>}
 */
async function listServiceTokens(pool, { tenantId, actorUserId }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows } = await client.query('SELECT id, name, created_at, expires_at, last_used_at FROM service_tokens WHERE tenant_id = $1 ORDER BY created_at', [tenantId]);
        const iso = (d) => (d ? d.toISOString() : null);
        return rows.map((r) => ({ id: r.id, name: r.name, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at), lastUsedAt: iso(r.last_used_at) }));
    });
}

/**
 * Revokes a token at once. Admins only; audited.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, actorUserId: string, id: string }} input
 * @returns {Promise<boolean>} whether there was one
 */
async function revokeServiceToken(pool, { tenantId, actorUserId, id }) {
    return withScope(pool, { tenantId }, async (client) => {
        await assertAdmin(client, { tenantId, userId: actorUserId });
        const { rows: owned } = await client.query('SELECT 1 FROM pdi_connections WHERE tenant_id = $1 AND service_token_id = $2 AND disconnected_at IS NULL', [tenantId, id]);
        if (owned.length) throw new ServiceTokenError('This token belongs to the connection with pdi; disconnect pdi in Settings → pdi instead');
        const { rows } = await client.query('DELETE FROM service_tokens WHERE tenant_id = $1 AND id = $2 RETURNING name', [tenantId, id]);
        if (!rows.length) return false;
        await recordAuditEvent(client, { tenantId, actorUserId, kind: 'service_token_revoked', subject: rows[0].name });
        return true;
    });
}

/**
 * Runs fn in one transaction under the token's workspace: the token row is found through its own RLS policy, its
 * expiry checked and its use noted.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * Every route but `/connection` needs the workspace's connection with pdi to be active (pending, connected or
 * degraded): the service API belongs to the pdi layer (design-docs/PDI-GATE-PLAN.pl.md).
 *
 * @param {{ token: string, now?: Date, requirePdi?: boolean }} input
 * @param {(client: import('pg').PoolClient, tenantId: string) => Promise<T>} fn
 * @returns {Promise<T>}
 * @throws {ServiceAuthError|ServiceNotFoundError} unknown, malformed or expired token; no active connection with pdi
 */
async function withServiceToken(pool, { token, now = new Date(), requirePdi = true }, fn) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new ServiceAuthError('A service token is required');
    return withScope(pool, { serviceTokenHash: hashToken(token) }, async (client) => {
        const { rows } = await client.query('SELECT id, tenant_id, expires_at FROM service_tokens WHERE token_hash = $1', [hashToken(token)]);
        if (!rows.length) throw new ServiceAuthError('Unknown service token');
        const { id, tenant_id: tenantId, expires_at: expiresAt } = rows[0];
        if (expiresAt && expiresAt <= now) throw new ServiceAuthError('The service token has expired');
        await setScope(client, { tenantId, serviceTokenHash: '' });
        if (requirePdi && !(await pdiLayer(client, { tenantId, now })).active) {
            throw new ServiceNotFoundError('This workspace is not connected with pdi (Settings → Integrations → pdi)');
        }
        await client.query('UPDATE service_tokens SET last_used_at = $3 WHERE tenant_id = $1 AND id = $2', [tenantId, id, now]);
        return fn(client, tenantId);
    });
}

/** The item in the jira-issues shape: the newest synced copy of a Jira issue, else a work item from a repo. */
async function findItem(client, tenantId, key) {
    const { rows } = await client.query('SELECT data FROM jira_issues WHERE tenant_id = $1 AND key = $2 ORDER BY synced_at DESC LIMIT 1', [tenantId, key]);
    if (rows.length) return { issue: rows[0].data, source: 'jira' };
    const work = workItemIssues(await readWorkItems(client, tenantId)).find((i) => i.key === key);
    return work ? { issue: work, source: 'repo' } : null;
}

/**
 * An item's status per environment as the dashboard shows it.
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, key: string, now?: Date }} input
 * @returns {Promise<{ key: string, title: string, type: string, source: 'jira'|'repo', envs: object, firstProdAt: string|null, releasedOnProd: boolean }>}
 * @throws {ServiceAuthError|ServiceRequestError|ServiceNotFoundError}
 */
async function serviceItemStatus(pool, { token, key, now = new Date() }) {
    if (typeof key !== 'string' || !WORK_ITEM_KEY.test(key)) throw new ServiceRequestError('An item key looks like PAY-12 or CHG-12');
    return withServiceToken(pool, { token, now }, async (client, tenantId) => {
        const found = await findItem(client, tenantId, key);
        if (!found) throw new ServiceNotFoundError(`No item ${key}`);
        const data = await readDashboardData(client, { tenantId });
        const status = itemStatus(data, found.issue, { now });
        return { key, title: found.issue.title, type: found.issue.type, source: found.source, ...status };
    });
}

function parseDay(value, name) {
    if (!DATE.test(value)) throw new ServiceRequestError(`${name} must be a date RRRR-MM-DD`);
    const d = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new ServiceRequestError(`${name} is not a real date`);
    return d;
}

const median = (values) => {
    if (!values.length) return null;
    const v = [...values].sort((a, b) => a - b);
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};

/**
 * PROD metrics per day (UTC) over a range: deployments, failed deployments, rollbacks and the median lead time from
 * Jira resolution to the first PROD deployment of the items that reached PROD that day. Repeated records of one
 * deployment count once (distinctDeployments()).
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, from?: string, to?: string, now?: Date }} input
 * @returns {Promise<{ environment: 'prod', from: string, to: string, days: Array<{ date: string, deployments: number, failedDeployments: number, rollbacks: number, leadTimeDaysMedian: number|null, leadTimeCount: number }> }>}
 * @throws {ServiceAuthError|ServiceRequestError}
 */
async function serviceMetrics(pool, { token, from, to, now = new Date() }) {
    const { start, end } = serviceRange({ from, to, now });
    const span = Math.round((end - start) / DAY_MS) + 1;
    return withServiceToken(pool, { token, now }, async (client, tenantId) => {
        const data = await readDashboardData(client, { tenantId });
        const { rows } = await client.query('SELECT DISTINCT ON (key) data FROM jira_issues WHERE tenant_id = $1 ORDER BY key, synced_at DESC', [tenantId]);
        const days = new Map();
        for (let i = 0; i < span; i++) {
            const date = new Date(start.getTime() + i * DAY_MS).toISOString().slice(0, 10);
            days.set(date, { date, deployments: 0, failedDeployments: 0, rollbacks: 0, lead: [] });
        }
        // Repeats of one deployment (same service, ref and outcome within the hour) count once (lib/metrics-model.js).
        for (const d of distinctDeployments(data.deployments.filter((x) => x.environment === 'prod'))) {
            if (!d.deployedAt) continue;
            const day = days.get(new Date(d.deployedAt).toISOString().slice(0, 10));
            if (!day) continue;
            if (d.status === 'failed') day.failedDeployments++;
            else day.deployments++;
            if (d.rollback) day.rollbacks++;
        }
        for (const l of leadTimes(data, rows.map((r) => r.data), { now })) {
            const day = days.get(l.firstProdAt.slice(0, 10));
            if (day) day.lead.push(l.days);
        }
        return {
            environment: 'prod',
            from: start.toISOString().slice(0, 10),
            to: end.toISOString().slice(0, 10),
            days: [...days.values()].map(({ lead, ...day }) => ({ ...day, leadTimeDaysMedian: median(lead), leadTimeCount: lead.length })),
        };
    });
}

/** The range of `/metrics` and `/flow`: YYYY-MM-DD in UTC, the last DEFAULT_RANGE_DAYS by default, at most MAX_RANGE_DAYS. */
function serviceRange({ from, to, now }) {
    const end = to ? parseDay(to, 'to') : new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
    const start = from ? parseDay(from, 'from') : new Date(end.getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS);
    if (start > end) throw new ServiceRequestError('from must not be after to');
    if (Math.round((end - start) / DAY_MS) + 1 > MAX_RANGE_DAYS) throw new ServiceRequestError(`At most ${MAX_RANGE_DAYS} days at a time`);
    return { start, end };
}

/**
 * Flow time (G3 step 1, design-docs/G3-FLOW-TIME-PLAN.pl.md): the items that first reached PROD in the range, from
 * their first commit, and the repo changes delivered in it (every slice on PROD), with medians. What tf and pdi
 * calibrate the automatic forecast with.
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, from?: string, to?: string, now?: Date }} input
 * @returns {Promise<{ from: string, to: string } & ReturnType<typeof flowTimes>>}
 * @throws {ServiceAuthError|ServiceRequestError}
 */
async function serviceFlow(pool, { token, from, to, now = new Date() }) {
    const { start, end } = serviceRange({ from, to, now });
    const until = new Date(end.getTime() + DAY_MS);
    const inRange = (at) => new Date(at) >= start && new Date(at) < until;
    return withServiceToken(pool, { token, now }, async (client, tenantId) => {
        const { rows: facts } = await client.query('SELECT issue_key, environment, first_deployed_at, first_commit_at FROM issue_deployments WHERE tenant_id = $1', [tenantId]);
        const { rows: workItems } = await client.query('SELECT item_key, kind, parent_key, status FROM work_items WHERE tenant_id = $1', [tenantId]);
        const all = flowTimes({ facts, workItems });
        const items = all.items.filter((i) => inRange(i.firstProdAt));
        const changes = all.changes.filter((c) => inRange(c.deliveredAt));
        return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), items, changes, summary: flowSummary(items, changes) };
    });
}

const keyNumber = (key) => Number(String(key).split('-').pop()) || 0;

/**
 * The repos' changes (F1 work items) with their problem, source, tasks and status per environment, newest first.
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, now?: Date }} input
 * @returns {Promise<{ changes: Array<{ key: string, title: string, status: string|null, problem: string|null, source: string|null, sourceReportedAt: string|null, intentCreated: string|null, subtasks: object|null, envs: object, firstProdAt: string|null, releasedOnProd: boolean, tasks: Array<{ key: string, title: string, status: string|null, prod: string, releasedOnProd: boolean }> }> }>}
 * @throws {ServiceAuthError}
 */
async function serviceChanges(pool, { token, now = new Date() }) {
    return withServiceToken(pool, { token, now }, async (client, tenantId) => {
        const issues = workItemIssues(await readWorkItems(client, tenantId));
        const data = await readDashboardData(client, { tenantId });
        const status = itemStatuses(data, issues, { now });
        const changes = issues.filter((i) => i.type === 'Epic').sort((a, b) => keyNumber(b.key) - keyNumber(a.key) || a.key.localeCompare(b.key));
        return {
            changes: changes.map((c) => ({
                key: c.key, title: c.title, status: c.status, problem: c.problem, source: c.sourceKey, sourceReportedAt: c.sourceReportedAt,
                intentCreated: c.intentCreated, subtasks: c.subtasks, ...status[c.key],
                tasks: issues.filter((i) => i.epicKey === c.key).map((i) => ({ key: i.key, title: i.title, status: i.status, prod: status[i.key].envs.prod.status, releasedOnProd: status[i.key].releasedOnProd })),
            })),
        };
    });
}

/**
 * The release plan as the Release plan tab shows it (repo plans and Jira lines).
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, now?: Date }} input
 * @returns {Promise<ReturnType<typeof releasePlan>>}
 * @throws {ServiceAuthError}
 */
async function serviceReleasePlan(pool, { token, now = new Date() }) {
    return withServiceToken(pool, { token, now }, async (client, tenantId) => releasePlan(await readDashboardData(client, { tenantId }), { now }));
}

/**
 * The workspace's flags as the flags panel knows them.
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, now?: Date }} input
 * @returns {Promise<{ flags: ReturnType<typeof flagsView> }>}
 * @throws {ServiceAuthError}
 */
async function serviceFlags(pool, { token, now = new Date() }) {
    return withServiceToken(pool, { token, now }, async (client, tenantId) => ({ flags: flagsView(await readDashboardData(client, { tenantId }), { now }) }));
}

/**
 * Each tracked service's latest successful deployment per environment, with drift.
 *
 * @param {import('pg').Pool} pool
 * @param {{ token: string, now?: Date }} input
 * @returns {Promise<{ services: ReturnType<typeof environmentsView> }>}
 * @throws {ServiceAuthError}
 */
async function serviceEnvironments(pool, { token, now = new Date() }) {
    return withServiceToken(pool, { token, now }, async (client, tenantId) => ({ services: environmentsView(await readDashboardData(client, { tenantId }), { now }) }));
}

/**
 * The metrics as CSV with a header, the shape tf's control_band.py reads (`--column rollbacks`); an empty cell where
 * a day has no lead time.
 *
 * @param {{ days: Array<object> }} metrics
 * @returns {string}
 */
function metricsCsv({ days }) {
    const lines = days.map((d) => [d.date, d.deployments, d.failedDeployments, d.rollbacks, d.leadTimeDaysMedian ?? '', d.leadTimeCount].join(','));
    return `${CSV_COLUMNS.join(',')}\n${lines.join('\n')}\n`;
}

module.exports = {
    serviceFlow,
    MAX_TOKENS, ServiceTokenError, ServiceAuthError, ServiceRequestError, ServiceNotFoundError,
    createServiceToken, insertServiceToken, withServiceToken, listServiceTokens, revokeServiceToken, serviceItemStatus, serviceMetrics, metricsCsv,
    serviceChanges, serviceReleasePlan, serviceFlags, serviceEnvironments,
};
