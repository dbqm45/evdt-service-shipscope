const { loadDashboardAssets, loadUiAssets, loadSuiteMarks, loadDesignAssets, ASSET_PATTERN, STYLE_PATTERN, FONT_PATTERN, MARK_PATTERN } = require('../lib/dashboard-assets');
const { getSettings } = require('../lib/deployments');
const { buildDashboardData } = require('../lib/dashboard-data');
const { listPiIssues } = require('../lib/jira-sync');
const { listChangeIssues, CHANGES_KEY } = require('../lib/work-items');
const { getSessionUser } = require('../lib/sessions');
const { listTenantsForUser, roleOf, TenantNotFoundError } = require('../lib/tenants');
const { withScope } = require('../lib/scope');
const { requestSync } = require('../lib/webhooks');

/**
 * The dashboard for one tenant (the existing docs/ page, whose app-data.js recognizes /t/<tenantId>/ and
 * loads its data from /api/tenants/<tenantId>/dashboard-data instead of data/*.json) AND the server's own
 * UI (settings per tenant, creating a first workspace, the invitation-accept page). Kept in one file,
 * unlike design-docs/REPORT_ARCH.md's proposed dashboard.js/ui.js split: both halves share the same loaded
 * `assets`/`ui` asset maps and the `sendUi` closure built from them, so splitting them would mean passing
 * that shared state across two files for no behavioral benefit.
 *
 * Sets `ctx.ui.sendUiPage` once `ui/invite.html` is confirmed deployed, for registerInvitationRoutes() to
 * read lazily — see that file's own comment for why a mutable, lazily-read slot is used instead of
 * depending on registration order.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {object} ctx see web.js's buildApp() for the full shape
 */
// This application's client id in the suite's identity service: its tile is the current one in the app switcher.
const SUITE_APP_ID = 'di-release';

function registerDashboardRoutes(app, ctx) {
    const {
        pool, githubApp, atlassian, requireUser, requireUserOrSignIn, signInUrl, dashboardDir, UI_DIR, DASHBOARD_HEADERS,
        UUID_PARAM, ui, cookies: { SESSION_COOKIE }, mockDashboard, encryptionKey, suiteApps,
    } = ctx;
    // `npm run dev:mock` (lib/mock-dashboard.js): members get the sample dataset instead of their tenant's data.
    const assertMember = (tenantId, userId) => withScope(pool, { tenantId }, async (client) => {
        if (!(await roleOf(client, { tenantId, userId }))) throw new TenantNotFoundError('Tenant not found');
    });
    const assets = loadDashboardAssets(dashboardDir);
    if (!assets.has('index.html')) app.log.warn(`dashboard files not found in ${dashboardDir}; /t/:tenantId/ will answer 503`);
    const tenantParams = { type: 'object', required: ['tenantId'], properties: { tenantId: UUID_PARAM } };

    app.get('/', async (request, reply) => {
        const user = await getSessionUser(pool, request.cookies[SESSION_COOKIE]);
        if (!user) return reply.redirect(signInUrl());
        const tenants = await listTenantsForUser(pool, user.id);
        return reply.redirect(tenants.length ? `/t/${tenants[0].id}/` : '/start');
    });

    async function assertMemberOf(tenantId, userId) {
        await withScope(pool, { tenantId }, async (client) => {
            if (!(await roleOf(client, { tenantId, userId }))) throw new TenantNotFoundError('Tenant not found');
        });
    }

    // The server's own pages: settings per tenant, and creating a first workspace.
    const uiAssets = loadUiAssets(UI_DIR, assets);
    // The suite's marks for the app switcher (lib/dashboard-assets.js loadSuiteMarks()).
    const suiteMenu = loadSuiteMarks(dashboardDir);
    for (const [name, asset] of suiteMenu.assets) uiAssets.set(name, asset);
    const sendUi = (reply, name) => {
        const page = uiAssets.get(name);
        if (!page) return reply.code(503).send({ error: 'Settings files are not deployed' });
        return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': page.type }).send(page.body);
    };
    if (uiAssets.has('invite.html')) ui.sendUiPage = sendUi;
    app.get('/start', { preHandler: requireUserOrSignIn }, async (request, reply) => sendUi(reply, 'start.html'));
    // Steps 3 and 4 of the first-run wizard (S3b, ui/start.js) for the workspace's admins; a member who opens it goes
    // to the dashboard, someone else gets the same 404 as for Settings.
    app.get('/t/:tenantId/start', {
        preHandler: requireUserOrSignIn,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        const { tenantId } = request.params;
        const role = await withScope(pool, { tenantId }, (client) => roleOf(client, { tenantId, userId: request.user.id }));
        if (!role) throw new TenantNotFoundError('Tenant not found');
        if (role !== 'admin') return reply.redirect(`/t/${tenantId}/`);
        return sendUi(reply, 'start.html');
    });
    app.get('/t/:tenantId/settings', {
        preHandler: requireUserOrSignIn,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        await assertMemberOf(request.params.tenantId, request.user.id);
        return sendUi(reply, 'settings.html');
    });
    // The suite's look, which style.css loads relative to itself, and the app's mark in the sidebar
    // (lib/dashboard-assets.js loadDesignAssets()).
    const design = loadDesignAssets(dashboardDir);
    const sendDesign = (reply, name) => {
        const asset = design.get(name);
        if (!asset) return reply.code(404).send({ error: 'Not found' });
        return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': asset.type }).send(asset.body);
    };
    const param = (pattern) => ({ type: 'string', pattern: pattern.source });
    const params = (name, pattern, tenant) => ({
        type: 'object', required: tenant ? ['tenantId', name] : [name],
        properties: { ...(tenant ? { tenantId: UUID_PARAM } : {}), [name]: param(pattern) },
    });
    for (const prefix of ['/ui', '/t/:tenantId']) {
        const tenant = prefix !== '/ui';
        app.get(`${prefix}/design/:file`, { schema: { params: params('file', STYLE_PATTERN, tenant) } }, async (request, reply) => sendDesign(reply, request.params.file));
        app.get(`${prefix}/design/fonts/:font`, { schema: { params: params('font', FONT_PATTERN, tenant) } }, async (request, reply) => sendDesign(reply, `fonts/${request.params.font}`));
        app.get(`${prefix}/design/marks/:mark`, { schema: { params: params('mark', MARK_PATTERN, tenant) } }, async (request, reply) => sendDesign(reply, `marks/${request.params.mark}`));
    }
    app.get('/ui/:asset', {
        schema: { params: { type: 'object', required: ['asset'], properties: { asset: { type: 'string', pattern: '^[a-z-]+\\.(js|css|svg)$' } } } },
    }, async (request, reply) => {
        const asset = uiAssets.get(request.params.asset);
        if (!asset) return reply.code(404).send({ error: 'Not found' });
        return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': asset.type }).send(asset.body);
    });
    // The app switcher (contract 0.38.0, docs/app-switcher.js): the applications of the workspace's linked suite
    // organization for a person signed in through the suite, from the identity service (lib/suite-apps.js). Anything
    // else (no suite, a GitHub session, an unlinked workspace, the identity service unavailable) is `{ apps: null }`,
    // and the page shows no menu. A member route: the workspace's organization is not shown to anyone else.
    app.get('/api/tenants/:tenantId/suite-apps', {
        preHandler: requireUser,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        reply.header('cache-control', 'no-store');
        const { suiteOrganization } = await getSettings(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id });
        if (!suiteApps || !suiteOrganization || !request.user.suiteSub) return { apps: null };
        const list = await suiteApps.forPerson({ organization: suiteOrganization, sub: request.user.suiteSub });
        if (!list) return { apps: null };
        return {
            organization: list.organization,
            current: (ctx.suite && ctx.suite.clientId) || SUITE_APP_ID,
            apps: list.applications.map((a) => ({ ...a, mark: suiteMenu.marks.has(a.app) ? `/ui/mark-${a.app}.svg` : null })),
        };
    });

    // Which optional parts this server has, so the settings page doesn't offer what isn't there.
    app.get('/api/features', async () => ({
        githubApp: Boolean(githubApp), jira: Boolean(atlassian),
        githubWebhooks: Boolean(githubApp?.webhookSecret), jiraWebhooks: Boolean(atlassian?.webhookUrl),
    }));

    // Relative asset URLs in index.html only resolve under the trailing slash.
    app.get('/t/:tenantId', { schema: { params: tenantParams } }, async (request, reply) => reply.redirect(`/t/${request.params.tenantId}/`));

    app.get('/t/:tenantId/', {
        preHandler: requireUserOrSignIn,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        await assertMemberOf(request.params.tenantId, request.user.id);
        const page = assets.get('index.html');
        if (!page) return reply.code(503).send({ error: 'Dashboard files are not deployed' });
        return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': page.type }).send(page.body);
    });

    // Scripts, stylesheet, icon: the same public code GitHub Pages serves, so no session needed.
    app.get('/t/:tenantId/:asset', {
        schema: {
            params: { type: 'object', required: ['tenantId', 'asset'], properties: { tenantId: UUID_PARAM, asset: { type: 'string', pattern: ASSET_PATTERN.source } } },
        },
    }, async (request, reply) => {
        const asset = assets.get(request.params.asset);
        if (!asset || request.params.asset === 'index.html') return reply.code(404).send({ error: 'Not found' });
        return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': asset.type }).send(asset.body);
    });

    app.get('/api/tenants/:tenantId/dashboard-data', {
        preHandler: requireUser,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (mockDashboard) {
            await assertMember(request.params.tenantId, request.user.id);
            // The sample shows everything, the pdi layer included.
            return { ...mockDashboard.data, capabilities: { pdi: true, insights: true } };
        }
        const data = await buildDashboardData(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id });
        // Someone is looking: ask the worker to read this tenant's endpoint sources now (lib/flag-poll.js onDemand,
        // which skips the ones read in the last minute). One small insert; a failure never fails the dashboard.
        if (encryptionKey) {
            await requestSync(pool, { source: 'flags', keys: [request.params.tenantId] })
                .catch((err) => request.log.warn({ err: err.message }, 'could not ask for a flags refresh'));
        }
        return data;
    });

    // One PI's Jira issues (what a data/jira-issues/<PI>.json shard holds); app-data.js's loadJiraIssuesForPi.
    app.get('/api/tenants/:tenantId/jira-issues', {
        preHandler: requireUser,
        schema: {
            params: tenantParams,
            querystring: { type: 'object', required: ['pi'], additionalProperties: false, properties: { pi: { type: 'string', minLength: 1, maxLength: 200 } } },
        },
    }, async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (mockDashboard) {
            await assertMember(request.params.tenantId, request.user.id);
            const pis = request.query.pi === '@now' ? (mockDashboard.data.jiraIndex.pis.find((p) => p.pi === '@now') || {}).includes || [] : [request.query.pi];
            return pis.flatMap((pi) => mockDashboard.issuesByPi[pi] || []);
        }
        // The Changes increment: work items read from the tracked repos (lib/work-items.js), not Jira.
        if (request.query.pi === CHANGES_KEY) return listChangeIssues(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id });
        return listPiIssues(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id, pi: request.query.pi });
    });
}

module.exports = { registerDashboardRoutes };
