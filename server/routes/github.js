const { refusedBySuiteOnly, SuiteOnlyAccessError } = require('../lib/suite-members');
const crypto = require('crypto');
const { listInstallationRepos, createInstallationToken } = require('../lib/github-app');
const { discoverFlagFiles, previewCodeSource } = require('../lib/flag-discovery');
const { checkCodeConfig } = require('../lib/flags-logic');
const { CODE_CONFIG } = require('../schemas/flag-code-config');
const { requestSync } = require('../lib/webhooks');
const { setServiceCatalogSource, removeServiceCatalogSource } = require('../lib/service-catalog');
const {
    listConnections, trackedRepoIdsForAdmin, trackRepo, untrackRepo, resyncRepo, updateRepoSettings, setRepoFlagStance, setRepoServiceRole, setRepoEnvironments, unlinkInstallation,
} = require('../lib/github-connections');

const { wizardReturn } = require('../lib/wizard-return');

const INSTALL_COOKIE = 'gh_install';

// GitHub's Setup URL redirect carries `state` only when the installation started from ShipScope. Without it there is
// nothing to link (an installation is linked only through ShipScope's own flow), so the page only says what to do.
const SETUP_WITHOUT_STATE_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ShipScope · GitHub</title></head>
<body>
<main>
<h1>Back from GitHub</h1>
<p>This change was made on GitHub directly, so ShipScope has nothing to link here.</p>
<ul>
<li>If your workspace already shows this GitHub account in Settings → GitHub, the change already applies: repositories
you gave the App access to appear there within a minute.</li>
<li>Otherwise connect it from ShipScope: open your workspace, then Settings → GitHub → Install.</li>
</ul>
<p><a href="/">Back to ShipScope</a></p>
</main>
</body>
</html>
`;

/**
 * FR-004/FR-006: connecting a tenant to GitHub through the App, and choosing tracked repos. Only
 * registered when `githubApp` is configured (see web.js's buildApp()).
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {object} ctx see web.js's buildApp() for the full shape
 */
function registerGitHubRoutes(app, ctx) {
    const {
        pool, githubApp, fetchFn, requireUser, assertAdminOf, safeEqual, splitCookie, baseCookie,
        cookies: { LINK_COOKIE }, UUID_PATTERN, UUID_PARAM, GITHUB_ID_PARAM, STATE_TTL_SECONDS, DASHBOARD_HEADERS,
    } = ctx;
    const tenantParams = { type: 'object', required: ['tenantId'], properties: { tenantId: UUID_PARAM } };
    const installCookie = { ...baseCookie, path: '/github', maxAge: STATE_TTL_SECONDS };
    const { WIZARD_QUERY, rememberWizard } = wizardReturn(ctx);

    app.get('/tenants/:tenantId/github', {
        preHandler: requireUser,
        schema: { params: tenantParams },
    }, async (request) => listConnections(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id }));

    // Step 1: an admin starts the installation on GitHub. From the first-run wizard (`?from=start`) the round trip
    // ends back in it (WIZARD_COOKIE, routes/auth.js).
    app.get('/tenants/:tenantId/github/install', {
        preHandler: requireUser,
        schema: { params: tenantParams, querystring: WIZARD_QUERY },
    }, async (request, reply) => {
        await assertAdminOf(request.params.tenantId, request.user.id);
        const state = crypto.randomBytes(16).toString('base64url');
        rememberWizard(reply, request);
        reply.setCookie(INSTALL_COOKIE, `${state}.${request.params.tenantId}`, installCookie);
        return reply.redirect(`https://github.com/apps/${githubApp.slug}/installations/new?state=${state}`);
    });

    // Step 2: GitHub's "Setup URL" redirect after installing (or reconfiguring) the App.
    app.get('/github/setup', {
        preHandler: requireUser,
        schema: {
            querystring: {
                type: 'object',
                // No state: the App was installed or reconfigured on GitHub itself, not from ShipScope.
                required: ['setup_action'],
                properties: {
                    installation_id: GITHUB_ID_PARAM,
                    setup_action: { type: 'string', enum: ['install', 'update', 'request'] },
                    state: { type: 'string', minLength: 1, maxLength: 64 },
                },
            },
        },
    }, async (request, reply) => {
        if (request.query.state === undefined) {
            return reply.headers({ ...DASHBOARD_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
                .send(SETUP_WITHOUT_STATE_PAGE);
        }
        const pending = splitCookie(request.cookies[INSTALL_COOKIE], /^[A-Za-z0-9_-]{22}$/, UUID_PATTERN);
        reply.clearCookie(INSTALL_COOKIE, installCookie);
        if (!pending || !safeEqual(pending[0], request.query.state)) {
            return reply.code(400).send({ error: 'Invalid or expired installation attempt; please start again from ShipScope' });
        }
        const tenantId = pending[1];
        // An organization member without owner rights can only request the installation; nothing to link yet.
        if (request.query.setup_action === 'request') {
            return reply.code(202).send({ status: 'pending-approval', message: 'An organization owner has to approve the installation on GitHub' });
        }
        if (!request.query.installation_id) return reply.code(400).send({ error: 'installation_id is missing' });
        await assertAdminOf(tenantId, request.user.id);
        // The workspace is named only by the cookie here, so the suite-only hook in web.js cannot see it.
        if (await refusedBySuiteOnly(pool, { tenantId, user: request.user })) throw new SuiteOnlyAccessError();

        // Step 3: a fresh sign-in, so the callback holds this user's token and can verify the installation.
        reply.setCookie(LINK_COOKIE, `${request.query.installation_id}.${tenantId}`, { ...baseCookie, path: '/auth/github', maxAge: STATE_TTL_SECONDS });
        return reply.redirect('/auth/github/login');
    });

    const installationParams = {
        type: 'object',
        required: ['tenantId', 'installationId'],
        properties: { tenantId: UUID_PARAM, installationId: GITHUB_ID_PARAM },
    };

    // The installation's repos as GitHub reports them now, each marked tracked or not. Admins only.
    app.get('/tenants/:tenantId/github/installations/:installationId/repositories', {
        preHandler: requireUser,
        schema: { params: installationParams },
    }, async (request) => {
        const installationId = Number(request.params.installationId);
        const tracked = await trackedRepoIdsForAdmin(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id, installationId });
        const repos = await listInstallationRepos({ app: githubApp, installationId, fetch: fetchFn });
        return { repositories: repos.map((repo) => ({ ...repo, tracked: tracked.has(repo.id) })) };
    });

    app.delete('/tenants/:tenantId/github/installations/:installationId', {
        preHandler: requireUser,
        schema: { params: installationParams },
    }, async (request, reply) => {
        const removed = await unlinkInstallation(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, installationId: Number(request.params.installationId),
        });
        if (!removed) return reply.code(404).send({ error: 'No such installation in this tenant' });
        return reply.code(204).send();
    });

    const repoParams = { type: 'object', required: ['tenantId', 'repoId'], properties: { tenantId: UUID_PARAM, repoId: GITHUB_ID_PARAM } };

    // Track a repo. Only a repo GitHub lists for one of the tenant's own installations can be tracked.
    app.put('/tenants/:tenantId/github/repos/:repoId', {
        preHandler: requireUser,
        schema: {
            params: repoParams,
            body: {
                type: 'object',
                required: ['installationId'],
                additionalProperties: false,
                properties: { installationId: { type: 'integer', minimum: 1 } },
            },
        },
    }, async (request, reply) => {
        const { tenantId } = request.params;
        const repoId = Number(request.params.repoId);
        const { installationId } = request.body;
        await trackedRepoIdsForAdmin(pool, { tenantId, actorUserId: request.user.id, installationId });
        const repo = (await listInstallationRepos({ app: githubApp, installationId, fetch: fetchFn })).find((r) => r.id === repoId);
        if (!repo) return reply.code(404).send({ error: 'That repository is not part of this installation' });
        return trackRepo(pool, { tenantId, actorUserId: request.user.id, installationId, repo });
    });

    // Version file and drift-ignore patterns: repo-relative, never absolute or with a `..` segment. Only
    // ever sent to GitHub's API as a path inside the repo, but rejected here rather than trusted there.
    const repoPath = (chars) => ({ type: 'string', minLength: 1, maxLength: 200, pattern: `^(?!/)(?!(.*/)?\\.\\.(/|$))${chars}$` });
    app.put('/tenants/:tenantId/github/repos/:repoId/settings', {
        preHandler: requireUser,
        schema: {
            params: repoParams,
            body: {
                type: 'object',
                required: ['versionFile', 'driftIgnorePaths'],
                additionalProperties: false,
                properties: {
                    versionFile: { anyOf: [{ type: 'null' }, repoPath('[A-Za-z0-9._/-]*[A-Za-z0-9._-]')] }, // a file: no trailing /
                    driftIgnorePaths: { type: 'array', maxItems: 50, uniqueItems: true, items: repoPath('[A-Za-z0-9._*/-]+') },
                },
            },
        },
    }, async (request, reply) => {
        const updated = await updateRepoSettings(pool, {
            tenantId: request.params.tenantId,
            actorUserId: request.user.id,
            repoId: Number(request.params.repoId),
            ...request.body,
        });
        if (!updated) return reply.code(404).send({ error: 'That repository is not tracked' });
        return updated;
    });

    // Whether a repo uses feature flags (ADR-003): `none` = declared without flags, `unknown` = not said yet. A repo
    // some flag source covers counts as tracked whatever is stored here.
    app.put('/tenants/:tenantId/github/repos/:repoId/flag-stance', {
        preHandler: requireUser,
        schema: {
            params: repoParams,
            body: { type: 'object', required: ['flagStance'], additionalProperties: false, properties: { flagStance: { type: 'string', enum: ['unknown', 'none'] } } },
        },
    }, async (request, reply) => {
        const updated = await setRepoFlagStance(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, repoId: Number(request.params.repoId), flagStance: request.body.flagStance,
        });
        if (!updated) return reply.code(404).send({ error: 'That repository is not tracked' });
        return updated;
    });

    // Whether the repo is a frontend or a backend (ADR-003): the dashboard warns when a frontend's flag is on while
    // the backend it needs has it off. null = not said.
    app.put('/tenants/:tenantId/github/repos/:repoId/role', {
        preHandler: requireUser,
        schema: {
            params: repoParams,
            body: { type: 'object', required: ['serviceRole'], additionalProperties: false, properties: { serviceRole: { anyOf: [{ type: 'null' }, { type: 'string', enum: ['frontend', 'backend'] }] } } },
        },
    }, async (request, reply) => {
        const updated = await setRepoServiceRole(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, repoId: Number(request.params.repoId), serviceRole: request.body.serviceRole,
        });
        if (!updated) return reply.code(404).send({ error: 'That repository is not tracked' });
        return updated;
    });

    // Which GitHub environment is test, qa or prod (or skipped) for this repo; unlisted names keep the default rule.
    app.put('/tenants/:tenantId/github/repos/:repoId/environments', {
        preHandler: requireUser,
        schema: {
            params: repoParams,
            body: {
                type: 'object',
                required: ['envMap'],
                additionalProperties: false,
                properties: {
                    envMap: {
                        type: 'object',
                        maxProperties: 50,
                        propertyNames: { type: 'string', minLength: 1, maxLength: 100, pattern: '^[^\\u0000-\\u001f]+$' },
                        additionalProperties: { type: 'string', enum: ['test', 'qa', 'prod', 'skip'] },
                    },
                },
            },
        },
    }, async (request, reply) => {
        const updated = await setRepoEnvironments(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, repoId: Number(request.params.repoId), envMap: request.body.envMap,
        });
        if (!updated) return reply.code(404).send({ error: 'That repository is not tracked' });
        return updated;
    });

    // Reads the repo's deployments again from the start (PRB-19: a fix in how they are read reaches the stored ones).
    app.post('/tenants/:tenantId/github/repos/:repoId/resync', {
        preHandler: requireUser,
        schema: { params: repoParams },
    }, async (request, reply) => {
        const repoId = Number(request.params.repoId);
        const done = await resyncRepo(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id, repoId });
        if (!done) return reply.code(404).send({ error: 'That repository is not tracked' });
        await requestSync(pool, { source: 'github', keys: [String(repoId)] });
        return done;
    });

    // The organization's service catalog (AN4, contract 0.33.0): the file in a tracked repo it is read from, read at
    // that repo's next sync (queued here). Its services decide each repo's role for the "FE on, BE off" warning.
    // The path has the contract's `repos[].path` shape (relative, no `..`, no wildcards) and a YAML or JSON name.
    const CATALOG_PATH = '^(?!/)(?!.*(?:^|/)\\.{1,2}(?:/|$))[^\\\\*?]+\\.(?:ya?ml|json)$';
    app.put('/tenants/:tenantId/github/service-catalog', {
        preHandler: requireUser,
        schema: {
            params: tenantParams,
            body: {
                type: 'object', required: ['repoId', 'path'], additionalProperties: false,
                properties: { repoId: { type: 'integer', minimum: 1 }, path: { type: 'string', minLength: 1, maxLength: 300, pattern: CATALOG_PATH } },
            },
        },
    }, async (request, reply) => {
        const done = await setServiceCatalogSource(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, repoId: request.body.repoId, path: request.body.path,
        });
        if (!done) return reply.code(404).send({ error: 'That repository is not tracked' });
        await requestSync(pool, { source: 'github', keys: [String(done.repoId)] });
        return done;
    });

    app.delete('/tenants/:tenantId/github/service-catalog', {
        preHandler: requireUser,
        schema: { params: tenantParams },
    }, async (request, reply) => {
        const removed = await removeServiceCatalogSource(pool, { tenantId: request.params.tenantId, actorUserId: request.user.id });
        if (!removed) return reply.code(404).send({ error: 'No service catalog is set' });
        return reply.code(204).send();
    });

    // Setting up flags in code (lib/flag-discovery.js): files that look like flags files, and how a reading would come
    // out per environment before it is saved. Read only; admins, since it reads the repository's files.
    const tokenFor = (installationId) => createInstallationToken({ app: githubApp, installationId, fetch: fetchFn });
    app.get('/tenants/:tenantId/github/repos/:repoId/flag-files', {
        preHandler: requireUser,
        schema: { params: repoParams },
    }, async (request, reply) => {
        await assertAdminOf(request.params.tenantId, request.user.id);
        const found = await discoverFlagFiles({ pool, tenantId: request.params.tenantId, repoId: Number(request.params.repoId), tokenFor, fetch: fetchFn });
        if (!found) return reply.code(404).send({ error: 'That repository is not tracked' });
        return found;
    });

    app.post('/tenants/:tenantId/github/repos/:repoId/flag-preview', {
        preHandler: requireUser,
        schema: { params: repoParams, body: { type: 'object', required: ['code'], additionalProperties: false, properties: { code: CODE_CONFIG } } },
    }, async (request, reply) => {
        await assertAdminOf(request.params.tenantId, request.user.id);
        const repoId = Number(request.params.repoId);
        const code = checkCodeConfig(request.body.code, { kind: 'build', repoIds: [repoId] });
        const envs = await previewCodeSource({ pool, tenantId: request.params.tenantId, repoId, code, tokenFor, fetch: fetchFn });
        if (!envs) return reply.code(404).send({ error: 'That repository is not tracked' });
        return { envs };
    });

    app.delete('/tenants/:tenantId/github/repos/:repoId', {
        preHandler: requireUser,
        schema: { params: repoParams },
    }, async (request, reply) => {
        const removed = await untrackRepo(pool, {
            tenantId: request.params.tenantId, actorUserId: request.user.id, repoId: Number(request.params.repoId),
        });
        if (!removed) return reply.code(404).send({ error: 'That repository is not tracked' });
        return reply.code(204).send();
    });
}

module.exports = { registerGitHubRoutes };
