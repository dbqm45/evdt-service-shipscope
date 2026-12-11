const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// ui/start.js is a classic browser script after docs/app-html.js; in Node it exports its functions and finds
// `html`/`raw`, `document`, `location` and `localStorage` as globals, like in the page.
Object.assign(global, require(path.join(__dirname, '..', '..', 'docs', 'app-html.js')));
const root = { innerHTML: '' };
global.document = { title: '', getElementById: (id) => (id === 'wizard' ? root : null) };
const assigned = [];
global.location = { pathname: '/start', hash: '', assign: (url) => assigned.push(url) };
const stored = new Map();
global.localStorage = { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)) };
const ui = require('../ui/start.js');

const TENANT = '11111111-2222-3333-4444-555555555555';
const str = (h) => String(h);
const ALL = { githubApp: true, jira: true, githubWebhooks: false, jiraWebhooks: false };

/** A fake fetch answering from `routes` ("METHOD /path" -> body or (body) => body), recording every call. */
function fakeFetch(routes = {}) {
    const calls = [];
    const fn = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : undefined;
        calls.push({ method: init.method, url, body });
        const answer = routes[`${init.method} ${url}`];
        if (answer instanceof Error) return new Response(JSON.stringify({ error: answer.message }), { status: 409 });
        if (answer === null) return new Response(null, { status: 204 });
        const value = typeof answer === 'function' ? answer(body) : answer ?? {};
        return new Response(JSON.stringify(value), { status: 200 });
    };
    return { fn, calls };
}

const form = (fields) => ({ elements: { namedItem: (name) => ({ value: fields[name] }) } });
const button = (dataset) => ({ dataset });

function resetState(extra = {}) {
    Object.assign(ui.wizardState, {
        tenantId: TENANT, features: ALL, picked: ['github', 'jira', 'flags'], name: '', error: null, busy: false,
        github: null, installationRepos: {}, jira: null, flagSources: null, once: null, invitation: null,
    }, extra);
}

test('pickedSources: GitHub always, in the order step 2 shows, unknown ids dropped', () => {
    assert.deepStrictEqual(ui.pickedSources(['flags', 'nope']), ['github', 'flags']);
    assert.deepStrictEqual(ui.pickedSources(null), ['github']);
    assert.deepStrictEqual(ui.pickedSources(['flags', 'jira', 'github']), ['github', 'jira', 'flags']);
    assert.strictEqual(ui.sourceCountText(1), '1 source selected');
    assert.strictEqual(ui.sourceCountText(3), '3 sources selected');
    assert.strictEqual(ui.wizardStorageKey(TENANT), `shipscope.wizard.${TENANT}`);
});

test('step 2: GitHub is required, Jira off without the Atlassian app, the name escaped, the count follows the choice', () => {
    const page = str(ui.renderSourcesStep({ features: ALL, picked: ['github', 'flags'], name: '"><img src=x>' }));
    assert.match(page, /Step 2 of 4/);
    assert.match(page, /data-action="create-workspace"/);
    assert.match(page, /value="github" data-action="toggle-source" checked disabled/);
    assert.match(page, /value="jira" data-action="toggle-source">/, 'not picked, but can be');
    assert.match(page, /value="flags" data-action="toggle-source" checked>/);
    assert.match(page, /2 sources selected/);
    assert.ok(!page.includes('<img src=x>'), 'the name is escaped');

    const noJira = str(ui.renderSourcesStep({ features: { ...ALL, jira: false }, picked: ['github', 'jira'], name: '' }));
    assert.match(noJira, /Not set up on this server/);
    assert.match(noJira, /value="jira" data-action="toggle-source" disabled>/);
    assert.match(noJira, /1 source selected/);
    assert.match(str(ui.renderSourcesStep({ features: ALL, picked: [], name: '', busy: true, error: 'Taken' })), /Taken[\s\S]*type="submit"[^>]*disabled/);
});

test('step 3: install the App, then track repositories; Continue only once one is tracked', () => {
    const empty = str(ui.renderConnectStep({ tenantId: TENANT, features: ALL, picked: ['github'], github: { installations: [], repos: [] }, jira: null, flagSources: [] }));
    assert.match(empty, /Step 3 of 4/);
    assert.match(empty, new RegExp(`href="/tenants/${TENANT}/github/install\\?from=start"`));
    assert.match(empty, /Track a repository to go on/);
    assert.match(empty, /<button type="button" class="dis-btn dis-btn--primary" disabled>Continue/);
    assert.ok(!/Jira issues|Feature flags/.test(empty), 'only the sources picked');
    assert.match(empty, new RegExp(`href="/t/${TENANT}/settings#getting-started"`));

    const github = { installations: [{ installationId: 5001, accountLogin: 'acme' }], repos: [{ repoId: 2, fullName: 'acme/web' }] };
    const installationRepos = { 5001: [{ id: 1, fullName: 'acme/<api>' }, { id: 2, fullName: 'acme/web' }] };
    const page = str(ui.renderConnectStep({ tenantId: TENANT, features: ALL, picked: ['github', 'jira', 'flags'], github, installationRepos, jira: { connected: false }, flagSources: [] }));
    assert.match(page, /data-action="track-repo" data-repo-id="1" data-installation-id="5001">Track</);
    assert.match(page, /data-action="untrack-repo" data-repo-id="2">/);
    assert.match(page, /acme\/&lt;api&gt;/);
    assert.match(page, /1 tracked/);
    assert.match(page, /<a class="dis-btn dis-btn--primary" href="#invite">Continue/);
    assert.match(page, new RegExp(`href="/tenants/${TENANT}/jira/connect\\?from=start"`));
    assert.match(page, /data-action="create-flag-source"/);
    assert.match(page, /covers the 1 tracked repository/);

    const failed = str(ui.renderConnectStep({ tenantId: TENANT, features: ALL, picked: ['github'], github: { installations: github.installations, repos: [] }, installationRepos: { 5001: { error: 'GitHub is down' } } }));
    assert.match(failed, /GitHub is down/);
    assert.strictEqual(ui.connectReady({ features: { ...ALL, githubApp: false }, github: null }), true, 'nothing to wait for without a GitHub App');
    assert.match(str(ui.renderConnectStep({ tenantId: TENANT, features: { ...ALL, githubApp: false }, picked: ['github'], github: null })), /no GitHub App configured/);
});

test('step 3: Jira connected points to Settings; a new flag source shows its token once', () => {
    const page = str(ui.renderConnectStep({
        tenantId: TENANT, features: ALL, picked: ['github', 'jira', 'flags'], github: { installations: [], repos: [] },
        jira: { connected: true, site: { name: 'acme', url: 'https://acme.atlassian.net' } },
        flagSources: [{ id: 's1' }], once: { name: 'Feature flags', token: 'shpf_secret' },
    }));
    assert.match(page, /Connected to acme\./);
    assert.match(page, new RegExp(`href="/t/${TENANT}/settings#jira"`));
    assert.match(page, /value="shpf_secret"/);
    assert.match(page, /1 source</);
    assert.ok(!page.includes('data-action="create-flag-source"'));
    assert.match(str(ui.renderConnectStep({ tenantId: TENANT, features: { ...ALL, jira: false }, picked: ['jira'], github: null })), /Not available/);
});

test('step 4: an invitation link, what is connected, and the way to the dashboard', () => {
    const page = str(ui.renderInviteStep({
        tenantId: TENANT, picked: ['github', 'jira', 'flags'], github: { repos: [{ repoId: 1 }, { repoId: 2 }] }, jira: { connected: false }, flagSources: [],
        invitation: { url: 'https://x.example/invitations/abc', role: 'member' },
    }));
    assert.match(page, /Step 4 of 4/);
    assert.match(page, /data-action="create-invitation"/);
    assert.match(page, /value="https:\/\/x\.example\/invitations\/abc"/);
    assert.match(page, /2 repositories tracked/);
    assert.match(page, /Jira<\/span>[\s\S]*not connected/);
    assert.match(page, /no source yet/);
    assert.match(page, new RegExp(`href="/t/${TENANT}/">Open the dashboard`));
    assert.ok(!/Jira/.test(str(ui.renderInviteStep({ tenantId: TENANT, picked: ['github'], github: null }))), 'only the sources picked');
});

test('actions: create the workspace, keep the choice, then go to its wizard', async (t) => {
    resetState({ tenantId: null, picked: ['flags'] });
    const { fn, calls } = fakeFetch({ 'POST /tenants': { tenant: { id: TENANT, name: 'EV' }, role: 'admin' } });
    t.mock.method(global, 'fetch', fn);
    await ui.runWizardAction('create-workspace', form({ name: '  EV  ' }));
    assert.deepStrictEqual(calls, [{ method: 'POST', url: '/tenants', body: { name: 'EV' } }]);
    assert.strictEqual(stored.get(`shipscope.wizard.${TENANT}`), '["github","flags"]');
    assert.strictEqual(assigned.at(-1), `/t/${TENANT}/start`);
    assert.strictEqual(ui.wizardState.error, null);
});

test('actions: a refused request shows its reason and re-renders', async (t) => {
    resetState({ tenantId: null });
    t.mock.method(global, 'fetch', fakeFetch({ 'POST /tenants': new Error('A workspace needs a name') }).fn);
    await ui.runWizardAction('create-workspace', form({ name: 'x' }));
    assert.strictEqual(ui.wizardState.error, 'A workspace needs a name');
    assert.strictEqual(ui.wizardState.busy, false);
    assert.match(String(root.innerHTML), /A workspace needs a name/);
    assert.strictEqual(document.title, 'DI Release — Get started');
});

test('actions: track and untrack a repository, create a flag source over the tracked ones, create an invitation', async (t) => {
    resetState();
    const github = { installations: [{ installationId: 5001, accountLogin: 'acme' }], repos: [{ repoId: 7, fullName: 'acme/api' }] };
    const { fn, calls } = fakeFetch({
        [`PUT /tenants/${TENANT}/github/repos/7`]: {},
        [`DELETE /tenants/${TENANT}/github/repos/7`]: null,
        [`GET /tenants/${TENANT}/github`]: github,
        [`POST /tenants/${TENANT}/flag-sources`]: (body) => ({ source: { id: 's1', name: body.name }, token: { id: 't1', token: 'shpf_once', expiresAt: null, environments: null } }),
        [`GET /tenants/${TENANT}/flag-sources`]: { sources: [{ id: 's1' }] },
        [`POST /tenants/${TENANT}/invitations`]: { invitation: { id: 'i1', role: 'admin' }, url: 'https://x.example/invitations/t' },
    });
    t.mock.method(global, 'fetch', fn);

    await ui.runWizardAction('track-repo', button({ repoId: '7', installationId: '5001' }));
    assert.deepStrictEqual(calls[0], { method: 'PUT', url: `/tenants/${TENANT}/github/repos/7`, body: { installationId: 5001 } });
    assert.deepStrictEqual(ui.wizardState.github, github);
    assert.match(document.title, /Connect your sources/);

    await ui.runWizardAction('untrack-repo', button({ repoId: '7' }));
    assert.strictEqual(calls[2].method, 'DELETE');

    await ui.runWizardAction('create-flag-source', form({ name: 'Flags', kind: 'runtime' }));
    assert.deepStrictEqual(calls.find((c) => c.method === 'POST').body, { name: 'Flags', kind: 'runtime', repoIds: [7] });
    assert.deepStrictEqual(ui.wizardState.once, { name: 'Flags', token: 'shpf_once' });
    assert.match(String(root.innerHTML), /shpf_once/);

    await ui.runWizardAction('create-invitation', form({ role: 'admin' }));
    assert.deepStrictEqual(calls.at(-1), { method: 'POST', url: `/tenants/${TENANT}/invitations`, body: { role: 'admin' } });
    assert.deepStrictEqual(ui.wizardState.invitation, { url: 'https://x.example/invitations/t', role: 'admin' });
    assert.strictEqual(ui.wizardState.error, null);
});
