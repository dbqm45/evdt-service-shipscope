// Settings and the first-run wizard under the browser's eye (S4b of the redesign): the real server (server/web.js) on a
// test database, with a fake GitHub and Atlassian from server/test/helpers, serving its pages with the real
// Content-Security-Policy. Every page of Settings (as an admin, and the two a member sees), the states that open on a
// click (the repository's card, the Track repository picker, a token shown once, Advanced sources) and the wizard's
// steps are checked the way accessibility.test.js checks the dashboard: nothing blocked by the policy, no script error,
// no serious or critical axe-core problem (axe-check.js).
//
// Needs TEST_DATABASE_URL (server/README.md) and the server's dependencies (`npm ci --prefix server`); without the
// database the file is skipped, so a run without Postgres still checks the rest.

const test = require('node:test');
const { before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { chromium } = require('playwright');
const { serveAxe, watchPage, checkPage } = require('./axe-check');

const SERVER = path.join(__dirname, '..', 'server');
const skip = process.env.TEST_DATABASE_URL ? false : 'TEST_DATABASE_URL is not set';

const USERS = { alice: { id: 880_000_001, login: 'alice' }, bob: { id: 880_000_002, login: 'bob' }, carol: { id: 880_000_003, login: 'carol' } };
const ACME = 7201;
const SITE = { id: 'cloud-a', url: 'https://acme.atlassian.net', name: 'acme', scopes: ['read:jira-work'] };
const REPOS = [{ id: 1, full_name: 'acme/web', private: true }, { id: 2, full_name: 'acme/api', private: true }, { id: 3, full_name: 'acme/docs', private: false }];

let browser;
let app;
const cleanup = [];
let origin;
let policy;
const seeded = {};

before(async () => {
    if (skip) return;
    const crypto = require('node:crypto');
    const { createTestDb } = require(path.join(SERVER, 'test/helpers/test-db'));
    const { AUTH, fakeGitHub, signIn, testGitHubApp } = require(path.join(SERVER, 'test/helpers/auth'));
    const { fakeAtlassian } = require(path.join(SERVER, 'test/helpers/atlassian'));
    const { connectPdiForTest } = require(path.join(SERVER, 'test/helpers/pdi'));
    const { buildApp } = require(path.join(SERVER, 'web'));
    const { withScope } = require(path.join(SERVER, 'lib/scope'));
    policy = require(path.join(SERVER, 'lib/content-security-policy')).CONTENT_SECURITY_POLICY;

    const { pool, teardown } = await createTestDb();
    cleanup.push(teardown);
    const jira = {
        'cloud-a': {
            boards: [{ id: 10, name: 'Sparks', type: 'scrum', location: { projectKey: 'ABC', projectName: 'Sparks' } }],
            sprints: { 10: [{ id: 103, name: 'Sparks 27.3.2', state: 'active', startDate: '2026-11-15', endDate: '2026-12-20' }] },
            fields: [{ id: 'customfield_10020', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }],
            issues: [],
        },
    };
    const atlassian = fakeAtlassian({ codes: { c1: [SITE] }, jira });
    const { app: githubApp, publicKey } = testGitHubApp();
    const github = fakeGitHub(USERS, {
        publicKey,
        installations: { [ACME]: { account: { login: 'acme', type: 'Organization' }, repos: REPOS } },
        userInstallations: { alice: [ACME] },
        repos: {},
    });
    const fetch = (url, init) => (/^https:\/\/(auth|api)\.atlassian\.com\//.test(url) ? atlassian.handler(url, init) : github(url, init));
    const ATLASSIAN = { clientId: 'atl-client', clientSecret: 'atl-secret', encryptionKey: crypto.randomBytes(32) };
    app = buildApp({ pool, auth: AUTH, githubApp, atlassian: ATLASSIAN, fetch });
    cleanup.push(() => app.close());

    const ok = async (res, status = 200) => { assert.strictEqual(res.statusCode, status, `${res.request?.url || ''} ${res.body}`); return res.json(); };
    const alice = await signIn(app, 'alice');
    const as = (sid, tenantId) => (method, url, payload) => app.inject({ method, url: `/tenants/${tenantId}${url}`, cookies: { sid }, payload });

    // A workspace with everything Settings can show: GitHub with a tracked repository, Jira with a board, a flag source
    // with a token and flags, an invitation, a member, pdi with a service token and an event subscription.
    const tenantId = (await ok(await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: alice }, payload: { name: 'Acme' } }), 201)).tenant.id;
    const call = as(alice, tenantId);
    await withScope(pool, { tenantId }, async (c) => {
        await c.query("INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type) VALUES ($1, $2, 'acme', 'Organization')", [tenantId, ACME]);
        await c.query("INSERT INTO tracked_repos (tenant_id, repo_id, installation_id, full_name, seen_environments) VALUES ($1, 1, $2, 'acme/web', ARRAY['staging', 'production'])", [tenantId, ACME]);
    });
    const start = await call('GET', '/jira/connect');
    const state = new URL(start.headers.location).searchParams.get('state');
    const cookie = start.cookies.find((c) => c.name === 'jira_connect').value;
    assert.strictEqual((await app.inject({ method: 'GET', url: `/auth/atlassian/callback?code=c1&state=${state}`, cookies: { sid: alice, jira_connect: cookie } })).statusCode, 302);
    await ok(await call('PUT', '/jira/boards', { boardIds: [10] }));
    const { token } = await ok(await call('POST', '/flag-sources', { name: 'Build flags', kind: 'build', repoIds: [1] }), 201);
    await ok(await app.inject({
        method: 'POST', url: '/api/flags/ingest', headers: { authorization: `Bearer ${token.token}` },
        payload: {
            schemaVersion: 2,
            observations: [
                { key: 'newCheckout', env: 'test', state: 'on' }, { key: 'newCheckout', env: 'prod', state: 'partial', rollout: 25 },
                { key: 'legacyExport', env: 'test', state: 'off' }, { key: 'legacyExport', env: 'prod', state: 'off' },
            ],
            flags: [{ key: 'newCheckout', description: 'The new checkout', jiraKeys: ['ABC-1'] }],
        },
    }));
    const { url: invitation } = await ok(await call('POST', '/invitations', { role: 'member' }), 201);
    const bob = await signIn(app, 'bob');
    await ok(await app.inject({ method: 'POST', url: `${new URL(invitation).pathname}/accept`, cookies: { sid: bob } }), 201);
    await ok(await call('POST', '/invitations', { role: 'admin' }), 201);
    await connectPdiForTest(pool, tenantId);
    await ok(await call('POST', '/service-tokens', { name: 'tf' }), 201);
    await ok(await call('POST', '/event-subscriptions', { url: 'https://hooks.example.com/shipscope', types: ['feature.released'] }), 201);

    // A workspace just created, nothing connected.
    const carol = await signIn(app, 'carol');
    const emptyId = (await ok(await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: carol }, payload: { name: 'Empty' } }), 201)).tenant.id;

    Object.assign(seeded, { tenantId, alice, bob, carol, emptyId });
    await app.listen({ port: 0, host: '127.0.0.1' });
    origin = `http://127.0.0.1:${app.server.address().port}`;
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    cleanup.push(() => browser.close());
});

// The other way round from the order they were made in: the browser, the server, then the database.
after(async () => { for (const done of cleanup.reverse()) await done(); });

/** A page of the server opened as `sid`, settled (no request in flight), with what it reports collected. */
async function open(t, sid, address, { width = 1440, height = 900 } = {}) {
    const context = await browser.newContext({ viewport: { width, height } });
    t.after(() => context.close());
    await context.addCookies([{ name: 'sid', value: sid, url: origin }]);
    await serveAxe(context, policy);
    // Nothing but this server: a link to GitHub or Atlassian is never followed, and nothing else is fetched.
    await context.route('**/*', (route) => (route.request().url().startsWith(`${origin}/`) ? route.fallback() : route.abort()));
    const page = await context.newPage();
    const errors = await watchPage(page);
    await page.goto(`${origin}${address}`);
    await page.waitForLoadState('networkidle');
    return { page, errors };
}

const ADMIN_PAGES = ['general', 'members', 'github', 'jira', 'flags', 'sources', 'pdi', 'danger', 'getting-started'];

for (const id of ADMIN_PAGES) {
    test(`Settings #${id} as an admin`, { skip }, async (t) => {
        const { page, errors } = await open(t, seeded.alice, `/t/${seeded.tenantId}/settings#${id}`);
        await page.locator('#settingsRoot h1, #settingsRoot h2').first().waitFor();
        await checkPage(t, page, errors, `#${id}`);
    });
}

for (const id of ['general', 'github']) {
    test(`Settings #${id} as a member`, { skip }, async (t) => {
        const { page, errors } = await open(t, seeded.bob, `/t/${seeded.tenantId}/settings#${id}`);
        await page.locator('#settingsRoot h1, #settingsRoot h2').first().waitFor();
        await checkPage(t, page, errors, `member #${id}`);
    });
}

test('Settings, opened: the repository card and the Track repository picker', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.alice, `/t/${seeded.tenantId}/settings#github`);
    await page.locator('[data-action="edit-repo"]').first().click();
    await page.waitForLoadState('networkidle');
    await page.locator('#settingsRoot form').first().waitFor();
    await checkPage(t, page, errors, 'repository card');
    await page.locator('[data-action="open-track-picker"]').first().click();
    await page.waitForLoadState('networkidle');
    await checkPage(t, page, errors, 'Track repository picker');
});

test('Settings, opened: a new token shown once and Advanced sources', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.alice, `/t/${seeded.tenantId}/settings#sources`);
    await page.locator('form[data-action="new-token"] [type="submit"]').first().click();
    await page.waitForLoadState('networkidle');
    await page.locator('#settingsRoot code, #settingsRoot input[readonly]').first().waitFor();
    await page.evaluate(() => document.querySelectorAll('details.settings-advanced').forEach((d) => { d.open = true; }));
    await checkPage(t, page, errors, 'token shown once, Advanced sources open');
});

test('Settings of an empty workspace (Getting started) and its narrow layout', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.carol, `/t/${seeded.emptyId}/settings`);
    await page.locator('#settingsRoot h1, #settingsRoot h2').first().waitFor();
    await checkPage(t, page, errors, 'empty workspace');
    const phone = await open(t, seeded.carol, `/t/${seeded.emptyId}/settings#general`, { width: 390, height: 844 });
    await phone.page.locator('#settingsRoot h1, #settingsRoot h2').first().waitFor();
    await checkPage(t, phone.page, phone.errors, 'empty workspace on a phone');
});

test('the wizard, step 2: sources and the workspace name', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.carol, '/start');
    await page.locator('form').first().waitFor();
    await checkPage(t, page, errors, '/start');
});

test('the wizard, step 3: connecting, with a tracked repository and without', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.alice, `/t/${seeded.tenantId}/start#connect`);
    await page.locator('h1').first().waitFor();
    await checkPage(t, page, errors, 'step 3, seeded');
    const empty = await open(t, seeded.carol, `/t/${seeded.emptyId}/start#connect`);
    await empty.page.locator('h1').first().waitFor();
    await checkPage(t, empty.page, empty.errors, 'step 3, empty');
});

test('the wizard, step 4: an invitation link made', { skip }, async (t) => {
    const { page, errors } = await open(t, seeded.alice, `/t/${seeded.tenantId}/start#invite`);
    await page.locator('form[data-action="create-invitation"] [type="submit"]').first().click();
    await page.waitForLoadState('networkidle');
    await page.locator('input[readonly], code').first().waitFor();
    await checkPage(t, page, errors, 'step 4 with a link');
});
