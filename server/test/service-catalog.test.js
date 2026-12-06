// The organization's service catalog (AN4, suite contract 0.33.0): checked against the pinned schema and the reference
// rules (lib/service-catalog-model.js), read from a tracked repo after its sync (lib/service-catalog.js), deciding each
// repo's role for the "FE on, BE off" warning and naming its services' owners on the dashboard and in Settings.
const { test } = require('node:test');
const assert = require('node:assert');
const { validate, KNOWN_KEYWORDS } = require('../lib/json-schema-lite');
const { checkCatalog, referenceProblems, servicesOfRepo, repoRole, serviceLine, ServiceCatalogError } = require('../lib/service-catalog-model');
const SCHEMA = require('../schemas/service-catalog.v0.33.0.schema.json');
const EXAMPLE = require('./fixtures/service-catalog.v0.33.0.example.json');

const copy = () => JSON.parse(JSON.stringify(EXAMPLE));

test('the pinned schema uses only keywords json-schema-lite enforces, and the contract example is valid', () => {
    const unknown = new Set();
    const walk = (node) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== 'object') return;
        for (const [k, v] of Object.entries(node)) {
            if (!KNOWN_KEYWORDS.includes(k)) unknown.add(k);
            if (k === 'properties' || k === '$defs') Object.values(v).forEach(walk);
            else walk(v);
        }
    };
    walk(SCHEMA);
    assert.deepStrictEqual([...unknown], []);
    assert.deepStrictEqual(validate(SCHEMA, EXAMPLE), []);
    assert.strictEqual(checkCatalog(copy(), { schema: SCHEMA }).services.length, 3);
    assert.strictEqual(checkCatalog(copy(), { schema: SCHEMA, organization: 'ck-global' }).organization, 'ck-global');
});

test('checkCatalog: the schema, the reference rules and the linked organization refuse a catalog, naming why', () => {
    const refused = (change, organization = null) => {
        const c = copy();
        change(c);
        try {
            checkCatalog(c, { schema: SCHEMA, organization });
        } catch (err) {
            assert.ok(err instanceof ServiceCatalogError);
            return err.message;
        }
        return null;
    };
    assert.match(refused((c) => { c.services[0].owner.email = 'anna@example.com'; }), /services\[0\]\.owner\.email: is not allowed/, 'no e-mail (DI3)');
    assert.match(refused((c) => { c.services[0].name = 'Charging App'; }), /services\[0\]\.name: does not match/);
    assert.match(refused((c) => { c.services[0].depends_on = ['charging-sessions', 'charging-sessions']; }), /depends_on: has the same item more than once/);
    assert.match(refused((c) => { c.services[0].depends_on = ['nope']; }), /"charging-app" depends on "nope", which is not in the catalog/);
    assert.match(refused((c) => { c.services[0].depends_on = ['charging-app']; }), /"charging-app" depends on itself/);
    assert.match(refused((c) => { c.services.push(copy().services[0]); }), /"charging-app" is listed more than once/);
    assert.match(refused((c) => { c.services[1].repos[0].path = '../etc'; }), /repos\[0\]\.path: does not match/);
    assert.match(refused(() => {}, 'other-org'), /^organization: the catalog is for "ck-global", this workspace is linked to "other-org"$/);
    assert.ok(!refused(() => {}, 'ck-global'));
    assert.deepStrictEqual(referenceProblems(EXAMPLE), []);
    assert.throws(() => checkCatalog([1], { schema: SCHEMA }), ServiceCatalogError);
});

test('servicesOfRepo and repoRole: a repo\'s services (case ignored, names only) and the role they give it', () => {
    const app = servicesOfRepo(EXAMPLE, 'CK-Global/Charging-App');
    assert.deepStrictEqual(app, [{
        service: 'charging-app', title: 'Charging app', kind: 'frontend', status: 'active',
        owner: { name: 'Anna' }, deputy: { name: 'Marek' }, team: 'Driver experience',
    }]);
    assert.ok(!JSON.stringify(app).includes('3f1c2a9e'), 'no suite id leaves the catalog');
    assert.deepStrictEqual(repoRole(app, 'backend'), { role: 'frontend', from: 'catalog' }, 'the catalog wins over the hand-set role');

    const platform = servicesOfRepo(EXAMPLE, 'ck-global/ev-platform');
    assert.deepStrictEqual(platform.map((s) => s.service), ['charging-sessions', 'document-processing']);
    assert.deepStrictEqual(repoRole(platform, null), { role: 'backend', from: 'catalog' }, 'a worker beside a backend leaves it a backend');
    assert.strictEqual(serviceLine(platform[1]), 'document-processing (worker) [deprecated]: Ewa');

    const mixed = [{ kind: 'frontend' }, { kind: 'backend' }];
    assert.deepStrictEqual(repoRole(mixed, 'frontend'), { role: null, from: 'catalog', reason: 'mixed' }, 'both kinds: not guessed');
    assert.deepStrictEqual(repoRole([{ kind: 'worker' }, { kind: null }], 'backend'), { role: null, from: 'catalog', reason: 'other' });
    assert.deepStrictEqual(repoRole([], 'backend'), { role: 'backend', from: 'manual' }, 'a repo the catalog does not name keeps its role');
    assert.deepStrictEqual(servicesOfRepo(null, 'a/b'), []);
});

if (!process.env.TEST_DATABASE_URL) {
    test('real-Postgres tests skipped (TEST_DATABASE_URL not set)', { skip: true }, () => {});
    return;
}

const { createTestDb } = require('./helpers/test-db');
const { fakeGitHub, testGitHubApp, AUTH, signIn } = require('./helpers/auth');
const { buildApp } = require('../web');
const { withScope } = require('../lib/scope');
const { refreshServiceCatalog } = require('../lib/service-catalog');

const sha = (n) => n.toString(16).padStart(40, 'd');
const FILE = 'service-catalog.yaml';
const yamlOf = (c) => JSON.stringify(c, null, 2); // JSON is YAML

async function setup(t) {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    const repo = { files: {}, fileCommits: {} };
    const { app: githubApp, publicKey } = testGitHubApp();
    const fake = fakeGitHub({ alice: { id: 850_200_001, login: 'alice' }, bob: { id: 850_200_002, login: 'bob' } }, { publicKey, repos: { 'ck-global/platform-docs': repo } });
    const calls = [];
    const fetch = (url, init) => {
        calls.push(url);
        return fake(url, init);
    };
    const app = buildApp({ pool, auth: AUTH, fetch, githubApp });
    t.after(() => app.close());
    const alice = await signIn(app, 'alice');
    const tenantId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: alice }, payload: { name: 'CK' } })).json().tenant.id;
    const rows = (sql, params = []) => withScope(pool, { tenantId }, async (c) => (await c.query(sql, params)).rows);
    await rows("INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type) VALUES ($1, 9, 'ck-global', 'Organization')", [tenantId]);
    for (const [id, name, role] of [[1, 'ck-global/platform-docs', null], [2, 'ck-global/charging-app', 'backend'], [3, 'ck-global/ev-platform', null], [4, 'ck-global/web', 'frontend']]) {
        await rows('INSERT INTO tracked_repos (tenant_id, repo_id, installation_id, full_name, service_role) VALUES ($1, $2, 9, $3, $4)', [tenantId, id, name, role]);
    }
    /** Puts the catalog file (text) at commit `n` as the newest commit touching it. */
    const commit = (n, text, path = FILE) => {
        repo.files[sha(n)] = { [path]: text };
        repo.fileCommits[path] = [sha(n)];
    };
    const read = () => refreshServiceCatalog({ pool, token: 'inst-token-1', tenantId, repo: { repoId: 1, fullName: 'ck-global/platform-docs' }, fetch });
    const call = (method, url, payload, sid = alice) => app.inject({ method, url: `/tenants/${tenantId}${url}`, cookies: { sid }, ...(payload && { payload }) });
    const dashboard = async () => (await app.inject({ method: 'GET', url: `/api/tenants/${tenantId}/dashboard-data`, cookies: { sid: alice } })).json();
    return { pool, app, alice, tenantId, rows, calls, commit, read, call, dashboard };
}

test('source: an admin chooses the file, the next sync of its repo reads it; unchanged = one request; members cannot choose', async (t) => {
    const { pool, app, calls, commit, read, call } = await setup(t);
    calls.length = 0;
    assert.deepStrictEqual(await read(), { skipped: true }, 'no catalog chosen: nothing is asked of GitHub');
    assert.strictEqual(calls.length, 0);

    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 1, path: '../x.yaml' })).statusCode, 400);
    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 1, path: 'catalog.txt' })).statusCode, 400);
    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 99, path: FILE })).statusCode, 404);
    const set = await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE });
    assert.strictEqual(set.statusCode, 200);
    assert.deepStrictEqual(set.json(), { repoId: 1, fullName: 'ck-global/platform-docs', path: FILE });
    assert.strictEqual((await pool.query("SELECT count(*)::int AS n FROM sync_requests WHERE source = 'github' AND external_key = '1'")).rows[0].n, 1, 'the repo\'s sync is queued');

    commit(1, yamlOf(EXAMPLE));
    calls.length = 0;
    assert.deepStrictEqual(await read(), { read: 3 });
    assert.strictEqual(calls.length, 2, 'the newest commit of the file, then the file');
    calls.length = 0;
    assert.deepStrictEqual(await read(), { unchanged: true });
    assert.strictEqual(calls.length, 1);

    const bob = await signIn(app, 'bob');
    const link = (await call('POST', '/invitations', { role: 'member' })).json().url;
    await app.inject({ method: 'POST', url: `${new URL(link).pathname}/accept`, cookies: { sid: bob } });
    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE }, bob)).statusCode, 403);
    assert.strictEqual((await call('DELETE', '/github/service-catalog', null, bob)).statusCode, 403);
    const seen = (await call('GET', '/github', null, bob)).json();
    assert.strictEqual(seen.serviceCatalog.services, 3, 'members see the catalog\'s state');
});

test('roles and owners: the catalog decides the role of the repos it names, others keep theirs; Settings and the dashboard show the owners', async (t) => {
    const { commit, read, call, dashboard } = await setup(t);
    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE })).statusCode, 200);
    commit(1, yamlOf(EXAMPLE));
    await read();

    const byName = Object.fromEntries((await dashboard()).componentsOrder.map((c) => [c.name, c]));
    assert.strictEqual(byName['charging-app'].serviceType, 'FE', 'catalog: frontend, though the admin had said backend');
    assert.strictEqual(byName['ev-platform'].serviceType, 'BE', 'catalog: a backend and a worker');
    assert.strictEqual(byName.web.serviceType, 'FE', 'not in the catalog: the hand-set role');
    assert.strictEqual(byName['platform-docs'].serviceType, null);
    assert.deepStrictEqual(byName['charging-app'].services.map((s) => [s.service, s.owner.name, s.deputy && s.deputy.name]), [['charging-app', 'Anna', 'Marek']]);
    assert.ok(!('services' in byName.web));
    assert.ok(!JSON.stringify(byName).includes('3f1c2a9e'), 'no suite id reaches the dashboard');

    const github = (await call('GET', '/github')).json();
    assert.deepStrictEqual({ ...github.serviceCatalog, readAt: typeof github.serviceCatalog.readAt }, {
        repoId: 1, fullName: 'ck-global/platform-docs', path: FILE, ref: sha(1), error: null, readAt: 'string',
        organization: 'ck-global', updatedAt: '2026-12-06T12:00:00Z', services: 3,
    });
    const repos = Object.fromEntries(github.repos.map((r) => [r.fullName, r]));
    assert.strictEqual(repos['ck-global/charging-app'].catalog.role, 'frontend');
    assert.strictEqual(repos['ck-global/web'].catalog, null);
});

test('a bad file keeps the last good catalog and says why; no file, a mismatched organization, removal and untracking', async (t) => {
    const { rows, commit, read, call, dashboard } = await setup(t);
    await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE });
    commit(1, yamlOf(EXAMPLE));
    await read();

    const broken = JSON.parse(JSON.stringify(EXAMPLE));
    broken.services[0].depends_on = ['nope'];
    commit(2, yamlOf(broken));
    assert.deepStrictEqual(await read(), { error: `${FILE}: services: "charging-app" depends on "nope", which is not in the catalog` });
    assert.strictEqual((await dashboard()).componentsOrder.find((c) => c.name === 'charging-app').serviceType, 'FE', 'the last good catalog still applies');
    commit(3, 'services: [');
    assert.match((await read()).error, /service-catalog\.yaml/);
    assert.strictEqual((await rows('SELECT ref FROM service_catalogs'))[0].ref, sha(3), 'the same bad file is not read again');

    // The workspace is linked to another organization of the suite: the catalog is not this workspace's.
    commit(4, yamlOf(EXAMPLE));
    await read();
    await rows("UPDATE tenants SET suite_organization = 'other-org'");
    assert.match((await read()).error, /^service-catalog\.yaml: organization: the catalog is for "ck-global"/);
    assert.strictEqual((await rows('SELECT catalog FROM service_catalogs'))[0].catalog, null);
    assert.strictEqual((await dashboard()).componentsOrder.find((c) => c.name === 'charging-app').serviceType, 'BE', 'back to the hand-set role');
    await rows('UPDATE tenants SET suite_organization = NULL');

    assert.strictEqual((await call('PUT', '/github/service-catalog', { repoId: 1, path: 'docs/services.json' })).statusCode, 200);
    assert.deepStrictEqual(await read(), { error: 'docs/services.json: no such file on the default branch' });

    assert.strictEqual((await call('DELETE', '/github/service-catalog')).statusCode, 204);
    assert.strictEqual((await call('DELETE', '/github/service-catalog')).statusCode, 404);
    await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE });
    await rows('DELETE FROM tracked_repos WHERE repo_id = 1');
    assert.deepStrictEqual(await rows('SELECT * FROM service_catalogs'), [], 'untracking its repo removes the catalog');
    const kinds = (await rows("SELECT kind FROM audit_events WHERE kind LIKE 'service_catalog%' ORDER BY id")).map((r) => r.kind);
    assert.deepStrictEqual(kinds, ['service_catalog_set', 'service_catalog_set', 'service_catalog_removed', 'service_catalog_set']);
});

test('RLS: service_catalogs is invisible and unwritable without the tenant\'s scope', async (t) => {
    const { pool, call, tenantId } = await setup(t);
    await call('PUT', '/github/service-catalog', { repoId: 1, path: FILE });
    assert.strictEqual((await pool.query('SELECT * FROM service_catalogs')).rows.length, 0);
    await assert.rejects(pool.query("INSERT INTO service_catalogs (tenant_id, repo_id, path) VALUES ($1, 2, 'x.yaml')", [tenantId]), /row-level security/);
});
