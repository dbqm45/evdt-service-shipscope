// Sign-in through the suite's identity service (design-docs/SUITE-LOGIN-PLAN.pl.md; ADR 17 §3 in dbqm45/pdi), beside
// GitHub: a fake OpenID provider (discovery, JWKS, a token endpoint that checks PKCE and issues an RS256 ID token with
// the claims a test chooses). The claims have the shape the real realm gives the di-release client with roles per
// organization (Keycloak 26.7.5, dbqm45/di-identity docs/plan-role-per-organizacja.md): no email (DI3).
const { test } = require('node:test');
const assert = require('node:assert');
const { loadSuiteConfig } = require('../lib/config');
const { suiteRole, suiteRoleIn } = require('../lib/suite-members');
const { createSuiteClient, readOrganizations } = require('../lib/suite-oidc');

const { ISSUER, SUITE, person, orgPerson, realmPerson, fakeSuite, suiteSignIn } = require('./helpers/suite');

test('the suite settings: all three or none; https, or http only on localhost', () => {
    assert.strictEqual(loadSuiteConfig({}), null);
    assert.deepStrictEqual(
        loadSuiteConfig({ SUITE_ISSUER: ISSUER, SUITE_CLIENT_SECRET: 's' }),
        { issuer: ISSUER, clientId: 'di-release', clientSecret: 's' },
    );
    assert.strictEqual(loadSuiteConfig({ SUITE_ISSUER: 'https://id.example.com/realms/suite', SUITE_CLIENT_ID: 'x', SUITE_CLIENT_SECRET: 's' }).clientId, 'x');
    assert.throws(() => loadSuiteConfig({ SUITE_ISSUER: ISSUER }), /SUITE_CLIENT_SECRET/);
    assert.throws(() => loadSuiteConfig({ SUITE_CLIENT_SECRET: 's' }), /SUITE_ISSUER/);
    assert.throws(() => loadSuiteConfig({ SUITE_ISSUER: 'http://id.example.com/realms/suite', SUITE_CLIENT_SECRET: 's' }), /https/);
});

test('the role in a workspace from the token: admin, else member for editor or viewer, else none', () => {
    assert.strictEqual(suiteRole(['viewer', 'admin']), 'admin');
    assert.strictEqual(suiteRole(['editor']), 'member');
    assert.strictEqual(suiteRole(['viewer']), 'member');
    assert.strictEqual(suiteRole([]), null);
    assert.strictEqual(suiteRole(['owner']), null);
});

test('the organization claim: an object keyed by alias with roles per organization; a plain list of aliases gives no roles', () => {
    const list = readOrganizations(['acme', 'globex'], 'di-release');
    assert.deepStrictEqual(list.organizations, ['acme', 'globex']);
    assert.deepStrictEqual([...list.organizationRoles], []);
    assert.deepStrictEqual(readOrganizations('acme', 'di-release').organizations, ['acme']);
    const object = readOrganizations({
        acme: { resource_access: { 'di-release': { roles: ['admin', 7] }, 'di-release-control': { roles: ['viewer'] } }, groups: ['/di-release/admin'] },
        globex: { resource_access: { 'di-release-control': { roles: ['admin'] } } },
        initech: { groups: [] },
        'Not An Alias!': { resource_access: { 'di-release': { roles: ['admin'] } } },
        bad: { resource_access: { 'di-release': 'admin' } },
    }, 'di-release');
    assert.deepStrictEqual(object.organizations, ['acme', 'globex', 'initech', 'bad']);
    assert.deepStrictEqual([...object.organizationRoles], [['acme', ['admin']]]);
    for (const claim of [undefined, null, 7, [7, null], {}]) {
        const none = readOrganizations(claim, 'di-release');
        assert.deepStrictEqual([none.organizations, [...none.organizationRoles]], [[], []]);
    }
    // An object key every JavaScript object has is not an alias the claim gave.
    assert.deepStrictEqual(readOrganizations(JSON.parse('{"__proto__": {"resource_access": {"di-release": {"roles": ["admin"]}}}}'), 'di-release').organizationRoles.size, 0);
});

test('the role in a linked workspace: only that organization\'s roles, never another organization\'s or realm-wide ones', () => {
    const organizationRoles = new Map([['acme', ['admin']], ['globex', ['viewer']]]);
    const organizations = ['acme', 'globex', 'initech'];
    // Admin in acme, viewer in globex: acme's workspace admin, globex's member.
    assert.strictEqual(suiteRoleIn({ organization: 'acme', organizations, organizationRoles }), 'admin');
    assert.strictEqual(suiteRoleIn({ organization: 'globex', organizations, organizationRoles }), 'member');
    // Named without a role, or not named: none.
    assert.strictEqual(suiteRoleIn({ organization: 'initech', organizations, organizationRoles }), null);
    assert.strictEqual(suiteRoleIn({ organization: 'umbrella', organizations, organizationRoles }), null);
    assert.strictEqual(suiteRoleIn({ organization: 'acme', organizations: ['acme'] }), null);
    // Roles given for an organization the token does not name do not count either.
    assert.strictEqual(suiteRoleIn({ organization: 'umbrella', organizations, organizationRoles: new Map([['umbrella', ['admin']]]) }), null);
});

test('the client asks for every organization and reads both shapes of the claim from the ID token', async () => {
    const fake = fakeSuite();
    const client = createSuiteClient({ ...SUITE, redirectUri: 'http://localhost:3000/auth/suite/callback', fetch: fake.fetchFn });
    const signIn = async () => {
        const { url, checks } = await client.start();
        assert.strictEqual(new URL(url).searchParams.get('scope'), 'openid profile organization:*');
        const code = new URLSearchParams(fake.approve(url)).get('code');
        return client.finish({ code, checks });
    };
    // The old shape: a list of aliases and realm-wide roles, which are not read.
    fake.state.claims = realmPerson(['editor'], ['acme', 'globex']);
    const before = await signIn();
    assert.deepStrictEqual([before.organizations, [...before.organizationRoles], before.roles], [['acme', 'globex'], [], undefined]);
    fake.state.claims = orgPerson({ acme: ['admin'], globex: ['viewer'] });
    const after = await signIn();
    assert.deepStrictEqual([after.organizations, [...after.organizationRoles], after.roles], [['acme', 'globex'], [['acme', ['admin']], ['globex', ['viewer']]], undefined]);
});

if (!process.env.TEST_DATABASE_URL) {
    test('real-Postgres suite sign-in tests skipped (TEST_DATABASE_URL not set)', { skip: true }, () => {});
    return;
}

const { createTestDb } = require('./helpers/test-db');
const { buildApp } = require('../web');
const { AUTH, fakeGitHub, signIn } = require('./helpers/auth');

/** An app with both sign-ins, and a GitHub user `gina` who owns the workspace Acme. */
async function setUp(t, { suite = SUITE } = {}) {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);
    const fake = fakeSuite(fakeGitHub({ gina: { id: 820_000_001, login: 'gina' } }));
    const app = buildApp({ pool, auth: AUTH, suite, fetch: fake.fetchFn });
    t.after(() => app.close());
    const gina = await signIn(app, 'gina');
    const tenantId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Acme' } })).json().tenant.id;
    const link = (organization, sid = gina) => app.inject({ method: 'PUT', url: `/tenants/${tenantId}/settings`, cookies: { sid }, payload: { suiteOrganization: organization } });
    const members = async () => (await app.inject({ method: 'GET', url: `/tenants/${tenantId}/members`, cookies: { sid: gina } })).json().members
        .map((m) => [m.githubLogin, m.role]);
    return { pool, app, fake, gina, tenantId, link, members };
}

test('without the suite settings the suite sign-in is off and /auth/login goes straight to GitHub', async (t) => {
    const { app } = await setUp(t, { suite: null });
    assert.strictEqual((await app.inject({ method: 'GET', url: '/auth/suite/login' })).statusCode, 404);
    const login = await app.inject({ method: 'GET', url: '/auth/login?returnTo=/start' });
    assert.strictEqual(login.statusCode, 302);
    assert.strictEqual(login.headers.location, '/auth/github/login?returnTo=%2Fstart');
});

test('with them, /auth/login offers both, and the suite sign-in asks with PKCE, state and nonce, no email', async (t) => {
    const { app, fake } = await setUp(t);
    const page = await app.inject({ method: 'GET', url: '/auth/login?returnTo=/start' });
    assert.strictEqual(page.statusCode, 200);
    assert.match(page.body, /href="\/auth\/github\/login\?returnTo=%2Fstart"/);
    assert.match(page.body, /href="\/auth\/suite\/login\?returnTo=%2Fstart"/);
    assert.ok(!/<script/i.test(page.body), 'no script on the page');
    // The suite's sign-in page (S3c, canvas "SoftLogowanie"): the work account first, GitHub as the other way in, no
    // Atlassian (D1), no organization in the lead (D4), the suite's marks as decoration (D3).
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.match(page.body, /<title>DI Release — Sign in<\/title>/);
    assert.match(page.body, /<h1 class="dis-h1 auth-title">Sign in to Delivery Intelligence<\/h1>/);
    assert.match(page.body, /<a class="dis-btn dis-btn--primary auth-primary" href="\/auth\/suite\/login\?returnTo=%2Fstart">Continue with work account/);
    assert.match(page.body, /<a class="dis-btn auth-alt" href="\/auth\/github\/login\?returnTo=%2Fstart">.*GitHub<\/a>/);
    assert.doesNotMatch(page.body, /Atlassian/);
    assert.match(page.body, /<div class="auth-apps" aria-hidden="true"><span class="dis-mark-tile auth-app auth-app--current"><img src="\/ui\/mark-di-release\.svg" alt=""><\/span>/);
    assert.match(page.body, /<link rel="stylesheet" href="\/ui\/auth\.css">/);
    assert.strictEqual((await app.inject({ method: 'GET', url: '/ui/auth.css' })).statusCode, 200);

    const start = await app.inject({ method: 'GET', url: '/auth/suite/login' });
    assert.strictEqual(start.statusCode, 302);
    const url = new URL(start.headers.location);
    assert.strictEqual(`${url.origin}${url.pathname}`, `${ISSUER}/protocol/openid-connect/auth`);
    assert.strictEqual(url.searchParams.get('client_id'), 'di-release');
    assert.strictEqual(url.searchParams.get('scope'), 'openid profile organization:*');
    assert.strictEqual(url.searchParams.get('redirect_uri'), `${AUTH.publicBaseUrl}/auth/suite/callback`);
    assert.strictEqual(url.searchParams.get('code_challenge_method'), 'S256');
    for (const p of ['state', 'nonce', 'code_challenge']) assert.match(url.searchParams.get(p), /^[\w-]{20,}$/);
    const cookie = start.cookies.find((c) => c.name === 'suite_state');
    assert.ok(cookie && cookie.httpOnly && cookie.path === '/auth/suite');
    assert.strictEqual(fake.state.tokenForms.length, 0);
});

test('an admin links the workspace to a suite organization; the change is audited and the alias is unique', async (t) => {
    const { app, link, tenantId, gina } = await setUp(t);
    const set = await link('acme');
    assert.strictEqual(set.statusCode, 200);
    assert.strictEqual(set.json().suiteOrganization, 'acme');
    assert.strictEqual((await link('Not An Alias!')).statusCode, 400);
    const events = (await app.inject({ method: 'GET', url: `/tenants/${tenantId}/audit-events`, cookies: { sid: gina } })).json().events;
    assert.deepStrictEqual(events.filter((e) => e.kind === 'suite_organization_changed').map((e) => [e.subject, e.actor]), [['acme', 'gina']]);
    const other = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Other' } })).json().tenant.id;
    const taken = await app.inject({ method: 'PUT', url: `/tenants/${other}/settings`, cookies: { sid: gina }, payload: { suiteOrganization: 'acme' } });
    assert.strictEqual(taken.statusCode, 409);
    assert.strictEqual((await link(null)).json().suiteOrganization, null);
});

test('people of the linked organization join with the role from their token; the same person stays one user', async (t) => {
    const { app, fake, link, members, pool } = await setUp(t);
    await link('acme');
    fake.state.claims = person(['editor'], ['acme'], '00000000-0000-4000-8000-0000000000a1');
    const first = await suiteSignIn(app, fake);
    assert.ok(first.sid);
    assert.strictEqual(first.back.headers.location, '/');
    const me = (await app.inject({ method: 'GET', url: '/me', cookies: { sid: first.sid } })).json();
    assert.strictEqual(me.user.githubLogin, 'Person a1');
    assert.deepStrictEqual(me.tenants.map((x) => x.role), ['member']);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person a1', 'member']]);
    const { rows } = await pool.query('SELECT github_user_id, github_login, suite_sub, display_name FROM users WHERE suite_sub IS NOT NULL');
    assert.deepStrictEqual(rows, [{ github_user_id: null, github_login: null, suite_sub: '00000000-0000-4000-8000-0000000000a1', display_name: 'Person a1' }]);
    // The client secret goes to the token endpoint only, with the PKCE verifier.
    assert.strictEqual(fake.state.tokenForms.at(-1).get('client_secret'), 'dummy-suite-secret');
    assert.match(fake.state.tokenForms.at(-1).get('code_verifier'), /^[\w-]{43,}$/);
});

test('a role change in the suite applies at the next sign-in; losing the organization or the role removes the membership', async (t) => {
    const { app, fake, link, members } = await setUp(t);
    await link('acme');
    const sub = '00000000-0000-4000-8000-0000000000b1';
    fake.state.claims = person(['admin'], ['acme'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person b1', 'admin']]);
    fake.state.claims = person(['viewer'], ['acme'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person b1', 'member']]);
    fake.state.claims = person([], ['acme'], sub);
    const noRole = await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
    // Signed in, but in no workspace: the same page as a new GitHub user.
    assert.ok(noRole.sid);
    assert.deepStrictEqual((await app.inject({ method: 'GET', url: '/me', cookies: { sid: noRole.sid } })).json().tenants, []);
    fake.state.claims = person(['admin'], ['acme'], sub);
    await suiteSignIn(app, fake);
    fake.state.claims = person(['admin'], ['globex'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
});

test('the last admin of a workspace is never removed or lowered by the suite', async (t) => {
    const { app, fake, link, members, gina, tenantId } = await setUp(t);
    await link('acme');
    const sub = '00000000-0000-4000-8000-0000000000c1';
    fake.state.claims = person(['admin'], ['acme'], sub);
    const { sid } = await suiteSignIn(app, fake);
    // Gina leaves: the suite person is now the only admin.
    const ginaId = (await app.inject({ method: 'GET', url: '/me', cookies: { sid: gina } })).json().user.id;
    assert.strictEqual((await app.inject({ method: 'DELETE', url: `/tenants/${tenantId}/members/${ginaId}`, cookies: { sid } })).statusCode, 204);
    fake.state.claims = person(['viewer'], ['acme'], sub);
    await suiteSignIn(app, fake);
    fake.state.claims = person([], ['globex'], sub);
    await suiteSignIn(app, fake);
    const left = (await app.inject({ method: 'GET', url: `/tenants/${tenantId}/members`, cookies: { sid } })).json().members;
    assert.deepStrictEqual(left.map((m) => [m.githubLogin, m.role]), [['Person c1', 'admin']]);
    assert.ok(members);
});

test('memberships the suite did not give stay: an invited suite person in an unlinked workspace keeps it', async (t) => {
    const { app, fake, gina } = await setUp(t);
    const other = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Unlinked' } })).json().tenant.id;
    fake.state.claims = person(['admin'], ['globex'], '00000000-0000-4000-8000-0000000000d1');
    const { sid } = await suiteSignIn(app, fake);
    const invite = (await app.inject({ method: 'POST', url: `/tenants/${other}/invitations`, cookies: { sid: gina }, payload: { role: 'member' } })).json();
    const token = invite.url.split('/').pop();
    assert.strictEqual((await app.inject({ method: 'POST', url: `/invitations/${token}/accept`, cookies: { sid } })).statusCode, 201);
    await suiteSignIn(app, fake);
    const tenants = (await app.inject({ method: 'GET', url: '/me', cookies: { sid } })).json().tenants;
    assert.deepStrictEqual(tenants.map((x) => [x.name, x.role]), [['Unlinked', 'member']]);
});

test('a token signed with another key, for another client, with another nonce or expired is refused, without a session', async (t) => {
    const { app, fake, link } = await setUp(t);
    await link('acme');
    fake.state.claims = person(['admin']);
    const bad = [
        ['key', () => { fake.state.key = fake.stranger; }],
        ['aud', () => { fake.state.tamper = (c) => ({ ...c, aud: 'di-release-control' }); }],
        ['azp', () => { fake.state.tamper = (c) => ({ ...c, azp: 'di-release-control' }); }],
        ['nonce', () => { fake.state.tamper = (c) => ({ ...c, nonce: 'forged' }); }],
        ['exp', () => { fake.state.tamper = (c) => ({ ...c, exp: Math.floor(Date.now() / 1000) - 600 }); }],
        ['iss', () => { fake.state.tamper = (c) => ({ ...c, iss: 'http://localhost:8180/realms/other' }); }],
    ];
    for (const [name, spoil] of bad) {
        const key = fake.state.key;
        spoil();
        const r = await suiteSignIn(app, fake);
        assert.strictEqual(r.sid, undefined, name);
        assert.strictEqual(r.back.statusCode, 502, name);
        fake.state.key = key;
        fake.state.tamper = (c) => c;
    }
    // A browser gets the refusal as a page with "Try again", in the suite's look (S3c); other clients keep the JSON.
    const goodKey = fake.state.key;
    fake.state.key = fake.stranger;
    const start = await app.inject({ method: 'GET', url: '/auth/suite/login?returnTo=/start' });
    const page = await app.inject({
        method: 'GET', url: `/auth/suite/callback?${fake.approve(start.headers.location)}`,
        headers: { accept: 'text/html,application/xhtml+xml' },
        cookies: { suite_state: start.cookies.find((c) => c.name === 'suite_state').value },
    });
    fake.state.key = goodKey;
    assert.strictEqual(page.statusCode, 502);
    assert.match(page.headers['content-type'], /^text\/html/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.match(page.body, /<p class="auth-problem" role="alert">.*<span>The suite sign-in failed; please try again<\/span><\/p>/s);
    assert.match(page.body, /href="\/auth\/login\?returnTo=%2Fstart">Try again/);
    assert.doesNotMatch(page.body, /<script/i);
    const json = await app.inject({ method: 'GET', url: '/auth/suite/callback?code=x&state=y' });
    assert.deepStrictEqual([json.statusCode, json.json()], [400, { error: 'Invalid or expired sign-in attempt; please start again' }]);
    const htmlRefusal = await app.inject({ method: 'GET', url: '/auth/suite/callback?code=x&state=y', headers: { accept: 'text/html' } });
    assert.strictEqual(htmlRefusal.statusCode, 400);
    assert.match(htmlRefusal.body, /href="\/auth\/login">Try again/, 'no returnTo to go back to');

    // A callback without the state cookie is refused before any token request.
    const forms = fake.state.tokenForms.length;
    const noCookie = await app.inject({ method: 'GET', url: '/auth/suite/callback?code=x&state=y' });
    assert.strictEqual(noCookie.statusCode, 400);
    assert.strictEqual(fake.state.tokenForms.length, forms);
});

test('a suite person can open a workspace of their own and is its admin', async (t) => {
    const { app, fake } = await setUp(t);
    fake.state.claims = person(['viewer'], ['globex'], '00000000-0000-4000-8000-0000000000e1');
    const { sid } = await suiteSignIn(app, fake);
    const created = await app.inject({ method: 'POST', url: '/tenants', cookies: { sid }, payload: { name: 'Mine' } });
    assert.strictEqual(created.statusCode, 201);
    assert.strictEqual(created.json().role, 'admin');
});

test('roles per organization: each linked workspace gets the role of its own organization', async (t) => {
    const { app, fake, link, gina, members } = await setUp(t);
    await link('acme');
    const globexId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: gina }, payload: { name: 'Globex' } })).json().tenant.id;
    assert.strictEqual((await app.inject({ method: 'PUT', url: `/tenants/${globexId}/settings`, cookies: { sid: gina }, payload: { suiteOrganization: 'globex' } })).statusCode, 200);
    const sub = '00000000-0000-4000-8000-0000000000f1';
    fake.state.claims = orgPerson({ acme: ['admin'], globex: ['viewer'] }, sub);
    const { sid } = await suiteSignIn(app, fake);
    const tenants = (await app.inject({ method: 'GET', url: '/me', cookies: { sid } })).json().tenants;
    assert.deepStrictEqual(tenants.map((x) => [x.name, x.role]).sort(), [['Acme', 'admin'], ['Globex', 'member']]);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person f1', 'admin']]);
    // The roles move with the organization: admin now in globex only.
    fake.state.claims = orgPerson({ acme: ['viewer'], globex: ['admin'] }, sub);
    await suiteSignIn(app, fake);
    const swapped = (await app.inject({ method: 'GET', url: '/me', cookies: { sid } })).json().tenants;
    assert.deepStrictEqual(swapped.map((x) => [x.name, x.role]).sort(), [['Acme', 'member'], ['Globex', 'admin']]);
});

test('roles per organization: a role in another organization gives nothing in this one', async (t) => {
    const { app, fake, link, members } = await setUp(t);
    await link('acme');
    const sub = '00000000-0000-4000-8000-0000000000f2';
    // A member of acme without a role there, admin in globex (no workspace linked to it).
    fake.state.claims = orgPerson({ acme: [], globex: ['admin'] }, sub);
    const { sid } = await suiteSignIn(app, fake);
    assert.ok(sid);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
    // Joined as an editor of acme, then without a role in acme: removed.
    fake.state.claims = person(['editor'], ['acme'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person f2', 'member']]);
    fake.state.claims = orgPerson({ acme: [], globex: ['admin'] }, sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
});

test('realm-wide roles no longer count: a top-level admin with no role in the organization gets no membership', async (t) => {
    const { app, fake, link, members } = await setUp(t);
    await link('acme');
    const sub = '00000000-0000-4000-8000-0000000000f3';
    fake.state.claims = realmPerson(['admin'], ['acme'], sub);
    const { sid } = await suiteSignIn(app, fake);
    assert.ok(sid);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
    assert.deepStrictEqual((await app.inject({ method: 'GET', url: '/me', cookies: { sid } })).json().tenants, []);
    // The same with the object shape: acme named without a role, the admin role only at the top level.
    fake.state.claims = { ...orgPerson({ acme: [] }, sub), resource_access: { 'di-release': { roles: ['admin'] } } };
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
    // A member who had joined is removed once the role is only realm-wide.
    fake.state.claims = person(['editor'], ['acme'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin'], ['Person f3', 'member']]);
    fake.state.claims = realmPerson(['admin'], ['acme'], sub);
    await suiteSignIn(app, fake);
    assert.deepStrictEqual(await members(), [['gina', 'admin']]);
});
