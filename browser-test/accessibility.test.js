// Accessibility (axe-core, WCAG 2.0/2.1 A and AA) and the Content-Security-Policy, in a real browser (Chromium through
// Playwright), on every view of the dashboard and on the pages the server renders around signing in (sign-in, a
// refused sign-in, the invitation page in its states) and GET /status.
// The pages are served by page.route() from an in-memory origin, http://shipscope.test, with the server's own
// header (server/lib/content-security-policy.js) and its own allowlisted files (server/lib/dashboard-assets.js), so a
// style attribute or an inline script the policy blocks shows here as a violation. The server's page renderers
// (server/lib/auth-pages.js, server/lib/status-page.js) need no dependency, so no server and no database run.
// The dashboard sits under /preview/, which is not /t/<tenantId>/, so it shows the built-in FALLBACK sample data.
// The checks themselves (axe-core, the policy, errors) are in axe-check.js.
// Run: npm ci && npx playwright install chromium && npm test (in browser-test/). CHROMIUM_PATH picks another binary.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const { CONTENT_SECURITY_POLICY } = require('../server/lib/content-security-policy');
const { loadDashboardAssets, loadUiAssets, loadSuiteMarks, loadDesignAssets } = require('../server/lib/dashboard-assets');
const { renderSignInPage, renderSignInError } = require('../server/lib/auth-pages');
const { statusModel, renderStatusPage } = require('../server/lib/status-page');

const { AXE, AXE_PATH, watchPage, checkPage } = require('./axe-check');

const ORIGIN = 'http://shipscope.test';
const HTML = 'text/html; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';

const dashboard = loadDashboardAssets(DOCS);
const ui = loadUiAssets(path.join(ROOT, 'server', 'ui'), dashboard);
const suiteMarks = loadSuiteMarks(DOCS);
const design = loadDesignAssets(DOCS);

const NOW = new Date();
const TENANT_ID = '11111111-2222-4333-8444-555555555555';
// The invitation previews GET /invitations/<token> answers fetch() with (routes/invitations.js), by token.
const INVITATIONS = {
    ['a'.repeat(32)]: { tenant: { id: TENANT_ID, name: 'EV Platform' }, role: 'member', status: 'pending', alreadyMember: false },
    ['b'.repeat(32)]: { tenant: { id: TENANT_ID, name: 'EV Platform' }, role: 'admin', status: 'pending', alreadyMember: true },
    ['c'.repeat(32)]: { tenant: { id: TENANT_ID, name: 'EV Platform' }, role: 'member', status: 'accepted', alreadyMember: false },
};

/** The server's pages, as the routes render them. */
function serverPage(pathname) {
    if (pathname === '/auth/login') {
        return renderSignInPage({ suiteUrl: '/auth/suite/login?returnTo=%2F', githubUrl: '/auth/github/login?returnTo=%2F', marks: suiteMarks.marks });
    }
    if (pathname === '/auth/refused') {
        return renderSignInError({ message: 'Invalid or expired sign-in attempt; please start again', retryUrl: '/auth/login' });
    }
    if (pathname === '/status') {
        const health = { status: 'degraded', checks: { heartbeat: { status: 'ok' }, deployments: { status: 'warn' }, webhooks: { status: 'fail' } } };
        const day = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10);
        const rows = [
            { day: day(2), component: 'heartbeat', ok: 1400, degraded: 40, down: 0 },
            { day: day(1), component: 'deployments', ok: 1000, degraded: 0, down: 440 },
            { day: day(0), component: 'heartbeat', ok: 600, degraded: 0, down: 0 },
        ];
        return renderStatusPage({ ...statusModel({ health, rows, now: NOW }), version: '0.0.0', now: NOW });
    }
    return null;
}

/** Answers every request to ORIGIN the way the web service would, with its headers; anything else is refused. */
async function serve(route) {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const send = (body, type, status = 200) => route.fulfill({
        status, body, headers: { 'content-type': type, 'content-security-policy': CONTENT_SECURITY_POLICY, 'x-content-type-options': 'nosniff' },
    });
    const asset = (map, name) => (map.has(name) ? send(map.get(name).body, map.get(name).type) : send('not found', 'text/plain', 404));

    if (pathname === AXE_PATH) return send(AXE, 'text/javascript; charset=utf-8');
    if (pathname.startsWith('/preview/design/')) return asset(design, pathname.slice('/preview/design/'.length));
    if (pathname.startsWith('/preview/')) return asset(dashboard, pathname.slice('/preview/'.length) || 'index.html');
    if (pathname.startsWith('/ui/design/')) return asset(design, pathname.slice('/ui/design/'.length));
    if (pathname.startsWith('/ui/mark-')) return asset(suiteMarks.assets, pathname.slice('/ui/'.length));
    if (pathname.startsWith('/ui/')) return asset(ui, pathname.slice('/ui/'.length));
    const invitation = /^\/invitations\/([A-Za-z0-9_-]{32})$/.exec(pathname);
    if (invitation) {
        if (!(request.headers().accept || '').includes('application/json')) return asset(ui, 'invite.html');
        const preview = INVITATIONS[invitation[1]];
        return preview ? send(JSON.stringify(preview), JSON_TYPE) : send(JSON.stringify({ error: 'Invitation not found' }), JSON_TYPE, 404);
    }
    const page = serverPage(pathname);
    return page ? send(page, HTML) : send('not found', 'text/plain', 404);
}

let browser;

before(async () => {
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});

after(async () => {
    await browser?.close();
});

/** A page at `address` on ORIGIN, with every CSP violation, script error and console error it reports. */
async function open(t, address, { width = 1440, height = 900 } = {}) {
    const context = await browser.newContext({ viewport: { width, height } });
    t.after(() => context.close());
    await context.route('**/*', (route) => (route.request().url().startsWith(`${ORIGIN}/`) ? serve(route) : route.abort()));
    const page = await context.newPage();
    const errors = await watchPage(page);
    await page.goto(`${ORIGIN}${address}`);
    await page.waitForLoadState('networkidle');
    return { page, errors };
}

// Every view of the menu, with the pdi layer (Release plan) and Insights (Flow metrics) on.
const VIEWS = ['product', 'tech', 'history', 'plan', 'insights', 'notes'];

for (const view of VIEWS) {
    test(`dashboard, ${view}: no serious accessibility problem, nothing blocked by the policy`, async (t) => {
        const { page, errors } = await open(t, '/preview/index.html?pdi=1&insights=1');
        await page.click(`.nav-view[data-view="${view}"]`);
        if (view === 'tech') await page.waitForSelector('#matrix .comp-row');
        await checkPage(t, page, errors, `dashboard ${view}`);
    });
}

test('dashboard: bar widths and column heights come from data-w/data-h, not style attributes', async (t) => {
    const { page, errors } = await open(t, '/preview/index.html?pdi=1&insights=1');
    await page.click('.nav-view[data-view="insights"]');
    const sizes = await page.evaluate(() => ({
        bars: [...document.querySelectorAll('[data-w]')].map((el) => [el.dataset.w, el.style.width]),
        columns: [...document.querySelectorAll('[data-h]')].map((el) => [el.dataset.h, el.style.height]),
    }));
    assert.ok(sizes.bars.length > 0 && sizes.columns.length > 0, 'the sample data draws bars and columns');
    for (const [w, width] of sizes.bars) assert.strictEqual(width, `${Math.min(100, Math.max(0, Number(w)))}%`);
    for (const [h, height] of sizes.columns) assert.strictEqual(height, `${Math.max(0, Number(h))}px`);
    assert.deepStrictEqual(errors, []);
});

const SERVER_PAGES = [
    ['sign-in', '/auth/login'],
    ['refused sign-in', '/auth/refused'],
    ['invitation, pending', `/invitations/${'a'.repeat(32)}`],
    ['invitation, already a member', `/invitations/${'b'.repeat(32)}`],
    ['invitation, used', `/invitations/${'c'.repeat(32)}`],
    ['invitation, not valid', `/invitations/${'d'.repeat(32)}`],
    ['status', '/status'],
];

for (const [label, address] of SERVER_PAGES) {
    test(`${label}: no serious accessibility problem, nothing blocked by the policy`, async (t) => {
        const { page, errors } = await open(t, address);
        if (address.startsWith('/invitations/')) await page.waitForFunction(() => !/Loading/.test(document.getElementById('inviteText').textContent));
        await checkPage(t, page, errors, label);
    });
}

test('the sign-in page on a phone: the same checks', async (t) => {
    const { page, errors } = await open(t, '/auth/login', { width: 390, height: 844 });
    await checkPage(t, page, errors, 'sign-in on a phone');
});
