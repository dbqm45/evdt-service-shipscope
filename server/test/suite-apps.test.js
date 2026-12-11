// The app switcher's list (contract 0.38.0): lib/suite-apps.js against a fake identity service (discovery, a
// client_credentials token endpoint, GET /api/suite/applications), and GET /api/tenants/:tenantId/suite-apps.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { validate } = require('../lib/json-schema-lite');
const { createSuiteApps, CACHE_MS, FAILURE_CACHE_MS } = require('../lib/suite-apps');
const { loadSuiteMarks } = require('../lib/dashboard-assets');
const SCHEMA = require('../schemas/applications.v0.38.0.schema.json');

const ISSUER = 'https://id.example.com/realms/suite';
const SUITE = { issuer: ISSUER, clientId: 'di-release', clientSecret: 'dummy-suite-secret' };
const SUB = '00000000-0000-4000-8000-0000000000b1';
const APPS = [
    { app: 'di-admin', name: 'Admin Console', url: 'https://id.example.com/admin', access: true },
    { app: 'di-release', name: 'DI Release', url: 'https://release.example.com', access: true },
    { app: 'di-channels', name: 'DI Channels', url: null, access: true },
    { app: 'di-definition', name: 'DI Definition', url: 'https://define.example.com', access: false },
];
const list = (organization = 'acme', applications = APPS) => ({ organization, generated_at: '2026-12-11T10:00:00Z', applications });

/** A fake identity service; `state.answer(url)` decides the applications list's answer. */
function fakeIdentity({ answer = () => ({ status: 200, body: list() }) } = {}) {
    const state = { tokens: 0, lists: [], tokenForms: [], answer, tokenValue: () => `token-${state.tokens}`, metaIssuer: ISSUER };
    const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchFn = async (url, init = {}) => {
        const u = new URL(url);
        if (u.pathname === '/realms/suite/.well-known/openid-configuration') {
            return json({ issuer: state.metaIssuer, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
        }
        if (u.pathname === '/realms/suite/protocol/openid-connect/token') {
            state.tokens += 1;
            state.tokenForms.push(new URLSearchParams(init.body));
            return json({ access_token: state.tokenValue(), expires_in: 300 });
        }
        if (u.pathname === '/api/suite/applications') {
            state.lists.push({ query: Object.fromEntries(u.searchParams), authorization: init.headers.authorization });
            const { status, body } = state.answer(u);
            return json(body, status);
        }
        return json({ error: 'not found' }, 404);
    };
    return { state, fetchFn };
}

const clock = () => {
    let t = Date.parse('2026-12-11T10:00:00Z');
    return { now: () => t, advance: (ms) => { t += ms; } };
};

test('json-schema-lite: a list of types takes any of them (the applications url: text or null)', () => {
    assert.deepStrictEqual(validate(SCHEMA, list()), []);
    const bad = list('acme', [{ app: 'di-release', name: 'DI Release', url: 7, access: true }]);
    assert.deepStrictEqual(validate(SCHEMA, bad), ['applications[0].url: is not text or empty']);
    const unsafe = list('acme', [{ app: 'di-release', name: 'DI Release', url: 'http://evil.example.com', access: true }]);
    assert.match(validate(SCHEMA, unsafe)[0], /^applications\[0\]\.url: does not match/);
});

test('the list: a client_credentials token, then the issuer origin\'s /api/suite/applications for that organization and person', async () => {
    const fake = fakeIdentity();
    const apps = createSuiteApps({ suite: SUITE, fetch: fake.fetchFn });
    assert.strictEqual(apps.applicationsUrl, 'https://id.example.com/api/suite/applications');
    const got = await apps.forPerson({ organization: 'acme', sub: SUB });
    assert.deepStrictEqual(got, { organization: 'acme', applications: APPS });
    assert.deepStrictEqual(fake.state.lists, [{ query: { organization: 'acme', sub: SUB }, authorization: 'Bearer token-1' }]);
    const form = fake.state.tokenForms[0];
    assert.deepStrictEqual([form.get('grant_type'), form.get('client_id'), form.get('client_secret')], ['client_credentials', 'di-release', 'dummy-suite-secret']);
});

test('the list is kept five minutes, the token until shortly before it expires', async () => {
    const fake = fakeIdentity();
    const c = clock();
    const apps = createSuiteApps({ suite: SUITE, fetch: fake.fetchFn, now: c.now });
    await apps.forPerson({ organization: 'acme', sub: SUB });
    await apps.forPerson({ organization: 'acme', sub: SUB });
    assert.strictEqual(fake.state.lists.length, 1);
    c.advance(CACHE_MS + 1);
    await apps.forPerson({ organization: 'acme', sub: SUB });
    assert.strictEqual(fake.state.lists.length, 2);
    assert.strictEqual(fake.state.tokens, 2, 'a 300 s token is asked for again after 270 s');
    await apps.forPerson({ organization: 'globex', sub: SUB });
    assert.strictEqual(fake.state.tokens, 2, 'one token for every person and organization');
});

test('no list without a suite person or organization, for a person outside the organization, or outside the contract', async () => {
    const logs = [];
    const fake = fakeIdentity();
    const apps = createSuiteApps({ suite: SUITE, fetch: fake.fetchFn, log: (msg, fields) => logs.push([msg, fields]) });
    for (const input of [{ organization: null, sub: SUB }, { organization: 'acme', sub: null }, { organization: 'acme', sub: 'gina' }, { organization: 'Not An Alias!', sub: SUB }]) {
        assert.strictEqual(await apps.forPerson(input), null);
    }
    assert.strictEqual(fake.state.lists.length, 0, 'nothing asked');

    fake.state.answer = () => ({ status: 404, body: { error: 'not found' } });
    assert.strictEqual(await apps.forPerson({ organization: 'acme', sub: SUB }), null);
    assert.deepStrictEqual(logs, [], 'a person outside the organization is no failure');

    const broken = [
        ['initech', { status: 200, body: list('initech', [{ ...APPS[0], email: 'x@example.com' }]) }, /breaks the contract \(applications\[0\]\.email: is not allowed\)/],
        ['globex', { status: 200, body: list('acme') }, /another organization/],
        ['umbrella', { status: 500, body: { error: 'boom' } }, /HTTP 500/],
        ['hooli', { status: 200, body: 'not json' }, /other than JSON/],
    ];
    for (const [organization, answer, why] of broken) {
        fake.state.answer = () => answer;
        assert.strictEqual(await apps.forPerson({ organization, sub: SUB }), null, organization);
        const [msg, fields] = logs.at(-1);
        assert.strictEqual(msg, 'suite applications list unavailable');
        assert.match(fields.reason, why);
    }
    const logged = JSON.stringify(logs);
    for (const secret of ['token-', 'dummy-suite-secret', 'x@example.com', SUB]) assert.ok(!logged.includes(secret), `${secret} is never logged`);
});

test('a failure is remembered for a minute; a refused token is replaced once; nothing throws', async () => {
    const c = clock();
    const fake = fakeIdentity();
    const apps = createSuiteApps({ suite: SUITE, fetch: fake.fetchFn, now: c.now });
    fake.state.answer = () => ({ status: 503, body: {} });
    assert.strictEqual(await apps.forPerson({ organization: 'acme', sub: SUB }), null);
    fake.state.answer = () => ({ status: 200, body: list() });
    assert.strictEqual(await apps.forPerson({ organization: 'acme', sub: SUB }), null, 'still the remembered failure');
    c.advance(FAILURE_CACHE_MS + 1);
    assert.ok(await apps.forPerson({ organization: 'acme', sub: SUB }));

    let first = true;
    fake.state.answer = () => (first ? ((first = false), { status: 401, body: {} }) : { status: 200, body: list('globex') });
    const tokensBefore = fake.state.tokens;
    assert.strictEqual((await apps.forPerson({ organization: 'globex', sub: SUB })).organization, 'globex');
    assert.strictEqual(fake.state.tokens, tokensBefore + 1);

    const down = createSuiteApps({ suite: SUITE, fetch: async () => { throw new TypeError('fetch failed'); } });
    assert.strictEqual(await down.forPerson({ organization: 'acme', sub: SUB }), null);
    const otherIssuer = fakeIdentity();
    otherIssuer.state.metaIssuer = 'https://evil.example.com/realms/suite';
    assert.strictEqual(await createSuiteApps({ suite: SUITE, fetch: otherIssuer.fetchFn }).forPerson({ organization: 'acme', sub: SUB }), null);
    assert.strictEqual(otherIssuer.state.tokens, 0, 'no secret sent to a token endpoint another issuer names');
});

test('the suite\'s marks by client id, from the pinned copy (the menu\'s look comes with every page\'s components.css)', () => {
    const { assets, marks } = loadSuiteMarks(path.join(__dirname, '..', '..', 'docs'));
    for (const id of ['di-admin', 'di-release', 'di-decision', 'di-definition', 'di-release-control']) {
        assert.ok(marks.has(id), id);
        assert.match(assets.get(`mark-${id}.svg`).body, /^<svg/);
    }
    assert.ok(![...assets.keys()].some((name) => name.endsWith('.css')), 'no stylesheet of its own any more');
    assert.deepStrictEqual(loadSuiteMarks(path.join(__dirname, 'no-such-dir')).assets.size, 0);
});

if (!process.env.TEST_DATABASE_URL) {
    test('real-Postgres suite-apps route tests skipped (TEST_DATABASE_URL not set)', { skip: true }, () => {});
    return;
}

const { createTestDb } = require('./helpers/test-db');
const { buildApp } = require('../web');
const { AUTH, fakeGitHub, signIn } = require('./helpers/auth');
const { SUITE: LOCAL_SUITE, person, fakeSuite, suiteSignIn } = require('./helpers/suite');

test('GET /api/tenants/:id/suite-apps: the linked organization\'s list for a suite person, else no menu', async (t) => {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    const fake = fakeSuite(fakeGitHub({ gina: { id: 820_000_001, login: 'gina' } }));
    const asked = [];
    const suiteApps = {
        forPerson: async (input) => {
            asked.push(input);
            return { organization: input.organization, applications: [...APPS, { app: 'di-quality', name: 'DI Quality', url: null, access: false }, { app: 'new-app', name: 'New', url: null, access: false }] };
        },
    };
    const app = buildApp({ pool, auth: AUTH, suite: LOCAL_SUITE, fetch: fake.fetchFn, suiteApps });
    t.after(() => app.close());
    const gina = await signIn(app, 'gina');
    const tenantId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Acme' } })).json().tenant.id;
    const get = (sid, id = tenantId) => app.inject({ method: 'GET', url: `/api/tenants/${id}/suite-apps`, cookies: sid ? { sid } : {} });

    assert.strictEqual((await get(null)).statusCode, 401);
    // Not linked yet, and a GitHub session: no menu, and the identity service is not asked.
    assert.deepStrictEqual((await get(gina)).json(), { apps: null });
    await app.inject({ method: 'PUT', url: `/tenants/${tenantId}/settings`, cookies: { sid: gina }, payload: { suiteOrganization: 'acme' } });
    assert.deepStrictEqual((await get(gina)).json(), { apps: null });
    assert.strictEqual(asked.length, 0);

    fake.state.claims = person(['viewer'], ['acme'], SUB);
    const { sid } = await suiteSignIn(app, fake);
    const res = await get(sid);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.headers['cache-control'], 'no-store');
    const body = res.json();
    assert.deepStrictEqual(asked, [{ organization: 'acme', sub: SUB }]);
    assert.deepStrictEqual([body.organization, body.current], ['acme', 'di-release']);
    assert.deepStrictEqual(body.apps.map((a) => [a.app, a.mark]), [
        ['di-admin', '/ui/mark-di-admin.svg'], ['di-release', '/ui/mark-di-release.svg'], ['di-channels', '/ui/mark-di-channels.svg'],
        ['di-definition', '/ui/mark-di-definition.svg'], ['di-quality', '/ui/mark-di-quality.svg'], ['new-app', null],
    ]);
    // Every mark it names is served from /ui/; the menu's classes come with /ui/design/components.css.
    for (const a of body.apps.filter((x) => x.mark)) assert.strictEqual((await app.inject({ method: 'GET', url: a.mark })).statusCode, 200, a.mark);
    assert.strictEqual((await app.inject({ method: 'GET', url: '/ui/suite-menu.css' })).statusCode, 404);
    const css = await app.inject({ method: 'GET', url: '/ui/design/components.css' });
    assert.deepStrictEqual([css.statusCode, css.headers['content-type'].split(';')[0]], [200, 'text/css']);
    assert.match(css.body, /\.dis-swtile\.is-current/);
    assert.strictEqual((await app.inject({ method: 'GET', url: '/ui/app-switcher.js' })).statusCode, 200);

    // Another workspace is not this person's: 404, as for every member route.
    const other = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Other' } })).json().tenant.id;
    assert.strictEqual((await get(sid, other)).statusCode, 404);

    // The identity service unavailable: no menu.
    suiteApps.forPerson = async () => null;
    assert.deepStrictEqual((await get(sid)).json(), { apps: null });
});

test('without the suite set up there is never a menu', async (t) => {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    const app = buildApp({ pool, auth: AUTH, fetch: fakeGitHub({ gina: { id: 820_000_001, login: 'gina' } }) });
    t.after(() => app.close());
    const gina = await signIn(app, 'gina');
    const tenantId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Acme' } })).json().tenant.id;
    assert.deepStrictEqual((await app.inject({ method: 'GET', url: `/api/tenants/${tenantId}/suite-apps`, cookies: { sid: gina } })).json(), { apps: null });
});
