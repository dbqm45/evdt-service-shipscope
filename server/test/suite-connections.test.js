// The suite's connections summary (pinned contract 0.29.0): GET /api/suite/connections?organization=<alias>, signed by
// the suite's Admin Console with SUITE_CONNECTIONS_SECRET, answering per tool for the workspaces linked to that
// organization (lib/suite-connections.js, routes/suite.js). Without the secret the route does not exist (decision DS2).
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { buildApp } = require('../web');
const { validate, KNOWN_KEYWORDS } = require('../lib/json-schema-lite');
const { loadSuiteConnectionsSecret } = require('../lib/config');
const { suiteSignatureValid, toolEntry, githubPlace, jiraPlace } = require('../lib/suite-connections');
const { JIRA_REVOKED_MESSAGE } = require('../lib/jira-connections');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schemas', 'connections-summary.v0.29.0.schema.json'), 'utf8'));
const EXAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'connections-summary.example.json'), 'utf8'));
const SECRET = 's'.repeat(40);
const EMPTY_POOL = { query: async () => ({ rows: [] }) };

function signed(url, { secret = SECRET, ts = Math.floor(Date.now() / 1000), signPath = url } = {}) {
    const mac = crypto.createHmac('sha256', secret).update(`${ts}.${signPath}`).digest('hex');
    return { method: 'GET', url, headers: { 'x-di-timestamp': String(ts), 'x-di-signature': `v1=${mac}` } };
}

function appWith(t, options) {
    const app = buildApp({ pool: EMPTY_POOL, ...options });
    t.after(() => app.close());
    return app;
}

test('the pinned schema is the contract\'s 0.29.0 copy, the validator knows every keyword, and the example passes', () => {
    assert.match(SCHEMA.title, /kontrakt suity 0\.29\.0/);
    const unknown = new Set();
    const walk = (schema) => {
        for (const [k, v] of Object.entries(schema)) {
            if (!KNOWN_KEYWORDS.includes(k)) unknown.add(k);
            if (k === 'properties' || k === '$defs') Object.values(v).forEach(walk);
            if (k === 'items' && typeof v === 'object') walk(v);
        }
    };
    walk(SCHEMA);
    assert.deepStrictEqual([...unknown], []);
    assert.deepStrictEqual(validate(SCHEMA, EXAMPLE), []);
    const tooLong = { ...EXAMPLE, connections: [{ tool: 'jira', state: 'error', error: 'x'.repeat(201) }] };
    assert.match(validate(SCHEMA, tooLong).join('\n'), /connections\[0\]\.error: longer than 200/);
    const tooMany = { ...EXAMPLE, connections: Array.from({ length: 51 }, () => ({ tool: 'jira', state: 'connected' })) };
    assert.match(validate(SCHEMA, tooMany).join('\n'), /connections: at most 50 items/);
});

test('SUITE_CONNECTIONS_SECRET: unset is off, short or spaced stops the start', () => {
    assert.strictEqual(loadSuiteConnectionsSecret({}), null);
    assert.strictEqual(loadSuiteConnectionsSecret({ SUITE_CONNECTIONS_SECRET: '' }), null);
    assert.strictEqual(loadSuiteConnectionsSecret({ SUITE_CONNECTIONS_SECRET: SECRET }), SECRET);
    assert.throws(() => loadSuiteConnectionsSecret({ SUITE_CONNECTIONS_SECRET: 'short' }), /at least 32/);
    assert.throws(() => loadSuiteConnectionsSecret({ SUITE_CONNECTIONS_SECRET: `${SECRET} x` }), /at least 32/);
});

test('suiteSignatureValid: the exact path and query, a timestamp within 5 minutes, v1= HMAC-SHA256', () => {
    const nowMs = 1_800_000_000_000;
    const ts = String(nowMs / 1000);
    const pathWithQuery = '/api/suite/connections?organization=acme';
    const mac = (p, t = ts) => `v1=${crypto.createHmac('sha256', SECRET).update(`${t}.${p}`).digest('hex')}`;
    assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp: ts, signature: mac(pathWithQuery), pathWithQuery, nowMs }), true);
    assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp: ts, signature: mac(pathWithQuery), pathWithQuery: `${pathWithQuery}x`, nowMs }), false);
    assert.strictEqual(suiteSignatureValid({ secret: 'other'.repeat(8), timestamp: ts, signature: mac(pathWithQuery), pathWithQuery, nowMs }), false);
    const old = String(nowMs / 1000 - 301);
    assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp: old, signature: mac(pathWithQuery, old), pathWithQuery, nowMs }), false);
    const edge = String(nowMs / 1000 + 300);
    assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp: edge, signature: mac(pathWithQuery, edge), pathWithQuery, nowMs }), true);
    for (const signature of [undefined, '', mac(pathWithQuery).slice(3), mac(pathWithQuery).toUpperCase()]) {
        assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp: ts, signature, pathWithQuery, nowMs }), false);
    }
    for (const timestamp of [undefined, '', '1.5', '-1', `${ts}0000000`]) {
        assert.strictEqual(suiteSignatureValid({ secret: SECRET, timestamp, signature: mac(pathWithQuery), pathWithQuery, nowMs }), false);
    }
});

test('toolEntry: the worst state, summed scope, the first connection, the latest fetch, places; nothing → not_connected', () => {
    const at = (s) => new Date(s);
    const github = [
        githubPlace({ installations: 1, connectedAt: at('2026-11-02T09:14:00.123Z'), connectedBy: 'Marek', repos: 3, failedRepos: 0, lastFetchAt: at('2026-12-01T09:56:00Z') }),
        githubPlace({ installations: 2, connectedAt: at('2026-11-05T00:00:00Z'), connectedBy: 'Ola', repos: 9, failedRepos: 2, lastFetchAt: at('2026-12-01T08:00:00Z') }),
        null,
    ];
    assert.deepStrictEqual(toolEntry('github', github), {
        tool: 'github', state: 'error', scope: { count: 12, unit: 'repositories' }, connected_by: 'Marek',
        connected_at: '2026-11-02T09:14:00Z', last_fetch_at: '2026-12-01T09:56:00Z', error: 'Last sync failed for 2 of 9 repositories', places: 2,
    });
    assert.deepStrictEqual(toolEntry('jira', [null]), { tool: 'jira', state: 'not_connected', places: 0 });
    const jira = (lastError) => jiraPlace({ connectedAt: at('2026-11-03T12:00:00Z'), connectedBy: null, boards: 4, lastError, lastFetchAt: null });
    assert.deepStrictEqual(toolEntry('jira', [jira(null)]), { tool: 'jira', state: 'connected', scope: { count: 4, unit: 'boards' }, connected_at: '2026-11-03T12:00:00Z', places: 1 });
    assert.strictEqual(toolEntry('jira', [jira(JIRA_REVOKED_MESSAGE), jira('Jira sync failed: <html>secret?</html>')]).state, 'expired');
    const failed = toolEntry('jira', [jira('Jira sync failed: Atlassian said token=abc')]);
    assert.strictEqual(failed.state, 'error');
    assert.strictEqual(failed.error, 'Last Jira sync failed', 'a stored message that may quote Atlassian is never passed on');
});

test('without SUITE_CONNECTIONS_SECRET the route does not exist', async (t) => {
    const app = appWith(t, {});
    const res = await app.inject(signed('/api/suite/connections?organization=acme'));
    assert.strictEqual(res.statusCode, 404);
});

test('a missing or wrong signature, an old timestamp or another path signed is a 401; a bad organization a 400', async (t) => {
    const app = appWith(t, { suiteConnectionsSecret: SECRET });
    const url = '/api/suite/connections?organization=acme';
    assert.strictEqual((await app.inject({ method: 'GET', url })).statusCode, 401);
    assert.strictEqual((await app.inject(signed(url, { secret: 'x'.repeat(40) }))).statusCode, 401);
    assert.strictEqual((await app.inject(signed(url, { ts: Math.floor(Date.now() / 1000) - 600 }))).statusCode, 401);
    assert.strictEqual((await app.inject(signed(url, { signPath: '/api/suite/connections?organization=other' }))).statusCode, 401);
    const unsignedBad = await app.inject({ method: 'GET', url: '/api/suite/connections?organization=Not_Valid' });
    assert.strictEqual(unsignedBad.statusCode, 401, 'the signature is checked before the parameters');
    for (const bad of ['Not_Valid', '-acme', 'a'.repeat(64), '']) {
        const res = await app.inject(signed(`/api/suite/connections?organization=${bad}`));
        assert.strictEqual(res.statusCode, 400, bad);
    }
    assert.strictEqual((await app.inject(signed('/api/suite/connections'))).statusCode, 400);
    assert.strictEqual((await app.inject(signed('/api/suite/connections?organization=acme&extra=1'))).statusCode, 400);
    const ok = await app.inject(signed(url));
    assert.strictEqual(ok.statusCode, 200, ok.body);
    assert.deepStrictEqual(ok.json().connections, []);
    assert.deepStrictEqual(validate(SCHEMA, ok.json()), []);
});

test('requests from one address are rate limited before the signature is checked', async (t) => {
    const app = appWith(t, { suiteConnectionsSecret: SECRET, suiteRateLimit: { capacity: 2, refillPerSecond: 0.001 } });
    const url = '/api/suite/connections?organization=acme';
    assert.strictEqual((await app.inject(signed(url))).statusCode, 200);
    assert.strictEqual((await app.inject({ method: 'GET', url })).statusCode, 401);
    const limited = await app.inject(signed(url));
    assert.strictEqual(limited.statusCode, 429);
    assert.ok(Number(limited.headers['retry-after']) > 0);
});

if (!process.env.TEST_DATABASE_URL) {
    test('real-Postgres suite connections tests skipped (TEST_DATABASE_URL not set)', { skip: true }, () => {});
    return;
}

const { createTestDb } = require('./helpers/test-db');
const { withScope } = require('../lib/scope');

test('linked workspaces are summed per tool with their own scopes; an unlinked organization gets []', async (t) => {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    const user = async (sql, params) => (await pool.query(sql, params)).rows[0].id;
    const marek = await user("INSERT INTO users (github_user_id, github_login) VALUES (910000001, 'marek') RETURNING id");
    const anna = await user("INSERT INTO users (suite_sub, display_name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Anna') RETURNING id");
    const tenant = async (name, organization) => (await pool.query('INSERT INTO tenants (name, suite_organization) VALUES ($1, $2) RETURNING id', [name, organization])).rows[0].id;
    // The unique index allows one workspace per organization today; the other linked organization proves the scoping.
    const acme = await tenant('Acme', 'acme');
    const globex = await tenant('Globex', 'globex');
    const unlinked = await tenant('Solo', null);

    await withScope(pool, { tenantId: acme }, async (c) => {
        await c.query(`INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type, created_by, created_at)
                       VALUES ($1, 77001, 'acme-org', 'Organization', $2, '2026-11-02T09:14:00Z')`, [acme, marek]);
        await c.query(`INSERT INTO tracked_repos (tenant_id, repo_id, installation_id, full_name, last_synced_at, last_sync_error) VALUES
                       ($1, 1, 77001, 'acme-org/api', '2026-12-01T09:56:00Z', NULL),
                       ($1, 2, 77001, 'acme-org/web', '2026-12-01T09:00:00Z', NULL)`, [acme]);
        await c.query(`INSERT INTO jira_connections (tenant_id, refresh_token_enc, site_url, connected_by, connected_at, last_synced_at, last_error)
                       VALUES ($1, 'v2.k1.SECRET-REFRESH-TOKEN', 'https://acme.atlassian.net', $2, '2026-11-03T12:00:00Z', '2026-12-01T08:40:00Z',
                               'Jira sync failed: Atlassian answered 401 for https://acme.atlassian.net?token=SECRET')`, [acme, anna]);
        await c.query("INSERT INTO jira_boards (tenant_id, board_id, name) VALUES ($1, 10, 'Team A'), ($1, 11, 'Team B')", [acme]);
    });
    await withScope(pool, { tenantId: globex }, async (c) => {
        await c.query("INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type) VALUES ($1, 77002, 'globex', 'User')", [globex]);
    });
    await withScope(pool, { tenantId: unlinked }, async (c) => {
        await c.query("INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type) VALUES ($1, 77003, 'solo', 'User')", [unlinked]);
    });

    const app = buildApp({ pool, suiteConnectionsSecret: SECRET, githubApp: { appId: '1', slug: 'x', privateKey: 'k' } });
    t.after(() => app.close());
    const res = await app.inject(signed('/api/suite/connections?organization=acme'));
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = res.json();
    assert.deepStrictEqual(validate(SCHEMA, body), []);
    assert.match(body.generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.deepStrictEqual({ ...body, generated_at: 'x' }, {
        app: 'di-release', organization: 'acme', generated_at: 'x',
        connections: [
            {
                tool: 'github', state: 'connected', scope: { count: 2, unit: 'repositories' }, connected_by: 'marek',
                connected_at: '2026-11-02T09:14:00Z', last_fetch_at: '2026-12-01T09:56:00Z', places: 1,
            },
            {
                tool: 'jira', state: 'error', scope: { count: 2, unit: 'boards' }, connected_by: 'Anna',
                connected_at: '2026-11-03T12:00:00Z', last_fetch_at: '2026-12-01T08:40:00Z', error: 'Last Jira sync failed', places: 1,
            },
        ],
    });
    for (const secret of ['SECRET', 'atlassian.net', '77001', 'acme-org', acme, globex, unlinked, '@']) {
        assert.ok(!res.body.includes(secret), `the answer must not carry ${secret}`);
    }

    // A workspace whose repo sync failed and whose Jira grant was revoked.
    await withScope(pool, { tenantId: acme }, async (c) => {
        await c.query("UPDATE tracked_repos SET last_sync_error = 'GitHub said: bad credentials ghs_SECRET' WHERE repo_id = 2");
        await c.query('UPDATE jira_connections SET last_error = $1', [JIRA_REVOKED_MESSAGE]);
    });
    const broken = (await app.inject(signed('/api/suite/connections?organization=acme'))).json();
    assert.deepStrictEqual(validate(SCHEMA, broken), []);
    assert.deepStrictEqual(broken.connections.map((c) => [c.tool, c.state, c.error]), [
        ['github', 'error', 'Last sync failed for 1 of 2 repositories'],
        ['jira', 'expired', JIRA_REVOKED_MESSAGE],
    ]);

    // Globex: GitHub without repos; Jira is not set up on this server, so it is not reported.
    const globexBody = (await app.inject(signed('/api/suite/connections?organization=globex'))).json();
    assert.deepStrictEqual(globexBody.connections, [{ tool: 'github', state: 'connected', scope: { count: 0, unit: 'repositories' }, connected_at: globexBody.connections[0].connected_at, places: 1 }]);
    assert.deepStrictEqual(validate(SCHEMA, globexBody), []);

    const none = (await app.inject(signed('/api/suite/connections?organization=nobody'))).json();
    assert.deepStrictEqual(none.connections, []);
    assert.deepStrictEqual(validate(SCHEMA, none), []);
});

test('a linked workspace without a tool this server offers reports it as not_connected', async (t) => {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    await pool.query("INSERT INTO tenants (name, suite_organization) VALUES ('Empty', 'empty')");
    const app = buildApp({ pool, suiteConnectionsSecret: SECRET, githubApp: { appId: '1', slug: 'x', privateKey: 'k' }, atlassian: { clientId: 'a', clientSecret: 'b', encryptionKey: Buffer.alloc(32) } });
    t.after(() => app.close());
    const body = (await app.inject(signed('/api/suite/connections?organization=empty'))).json();
    assert.deepStrictEqual(body.connections, [{ tool: 'github', state: 'not_connected', places: 0 }, { tool: 'jira', state: 'not_connected', places: 0 }]);
    assert.deepStrictEqual(validate(SCHEMA, body), []);
});
