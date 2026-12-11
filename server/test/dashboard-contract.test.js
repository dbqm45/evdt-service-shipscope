// Contract between the server's dashboard data and the frontend that reads it. The deployment and Jira syncs run
// against fake GitHub/Atlassian APIs, the data goes out through the real /dashboard-data and /jira-issues routes,
// and the real docs/app-*.js load it with loadData() in a vm and compute what the views show: release status by
// sub-task and blocker keys, the current version, the drift button, the never-trimmed issueDeployments. A field
// renamed on one side only (driftBehind.diff, relatedIssues, subtaskKeys, blockedByKeys, issueDeployments, ...)
// turns this red, where each side's own tests would still pass.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

if (!process.env.TEST_DATABASE_URL) {
    test('real-Postgres tests skipped (TEST_DATABASE_URL not set)', { skip: true }, () => {});
    return;
}

const { createTestDb } = require('./helpers/test-db');
const { connectPdiForTest } = require('./helpers/pdi');
const { AUTH, fakeGitHub, signIn, testGitHubApp } = require('./helpers/auth');
const { fakeAtlassian } = require('./helpers/atlassian');
const { buildApp } = require('../web');
const { withScope } = require('../lib/scope');
const { syncAll } = require('../lib/deployment-sync');

const DOCS = path.join(__dirname, '..', '..', 'docs');
// docs/index.html order, without app-main.js (it starts the page on load).
const SCRIPTS = ['app-html', 'app-icons', 'app-core', 'app-components', 'app-data', 'app-model', 'app-product', 'app-technical', 'app-technical-matrix'];
const USERS = { alice: { id: 870_000_001, login: 'alice' } };
const ACME = 7101;
const ATLASSIAN = { clientId: 'atl-client', clientSecret: 'atl-secret', encryptionKey: crypto.randomBytes(32) };
const SITE = { id: 'cloud-a', url: 'https://acme.atlassian.net', name: 'acme', scopes: ['read:jira-work'] };
const NOW = Date.now();
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const sha = (n) => n.toString(16).padStart(40, 'a');
const tree = (files) => ({ truncated: false, tree: Object.entries(files).map(([p, blob]) => ({ path: p, type: 'blob', sha: blob })) });
const issue = (key, type, fields = {}) => ({
    key,
    fields: {
        summary: `${key} title`, issuetype: { name: type, hierarchyLevel: 0 }, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        priority: { name: 'Major' }, created: '2026-09-01T10:00:00.000+0000', resolutiondate: null, project: { name: 'Sparks' },
        customfield_10020: [{ id: 103, name: 'Sparks 27.3.2' }], ...fields,
    },
});

/** The dashboard scripts in a vm, as served at /t/<tenantId>/, with fetch going to the app (signed in as `sid`). */
function loadFrontend(app, tenantId, sid) {
    const stub = () => ({ style: {}, dataset: {}, hidden: true, textContent: '', title: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, getAttribute: () => null, addEventListener() {} });
    const ctx = {
        console, URLSearchParams, URL, Date, Math, JSON, Promise, Map, Set,
        location: { pathname: `/t/${tenantId}/`, search: '', assign() { throw new Error('redirected to sign-in'); } },
        localStorage: { getItem: () => null, setItem() {} },
        document: { documentElement: stub(), body: stub(), getElementById: stub, querySelector: stub, querySelectorAll: () => [], createElement: stub, addEventListener() {} },
        fetch: async (url) => {
            const res = await app.inject({ method: 'GET', url, cookies: { sid } });
            return new Response(res.body, { status: res.statusCode, headers: { 'content-type': 'application/json' } });
        },
    };
    vm.createContext(ctx);
    for (const f of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(DOCS, `${f}.js`), 'utf8'), ctx, { filename: `${f}.js` });
    return (code) => vm.runInContext(code, ctx);
}

test('the frontend reads what the syncs stored: release status by sub-task and blocker keys, versions, drift, history', async (t) => {
    const { pool, teardown } = await createTestDb();
    t.after(teardown);

    // Jira: Story ABC-1 has sub-task ABC-7; Bug ABC-9 is blocked by ABC-1 and has no commit of its own; ABC-8 is untouched.
    const jira = {
        'cloud-a': {
            boards: [{ id: 10, name: 'Sparks', type: 'scrum', location: { projectKey: 'ABC', projectName: 'Sparks' } }],
            sprints: { 10: [{ id: 103, name: 'Sparks 27.3.2', state: 'active', startDate: '2026-08-15', endDate: '2026-09-01' }] },
            fields: [{ id: 'customfield_10020', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }],
            issues: [
                issue('ABC-1', 'Story', { labels: ['release:R1'], subtasks: [{ key: 'ABC-7', fields: { status: { statusCategory: { key: 'done' } } } }] }),
                issue('ABC-8', 'Story'),
                issue('ABC-9', 'Bug', { issuelinks: [{ type: { inward: 'is blocked by' }, inwardIssue: { key: 'ABC-1', fields: { status: { statusCategory: { key: 'indeterminate' } } } } }] }),
            ],
        },
    };
    const atlassian = fakeAtlassian({ codes: { c1: [SITE] }, jira });
    // GitHub: only the sub-task's key is in the commits; qa runs older code than test.
    const web = {
        deployments: [
            { id: 2, environment: 'test', sha: sha(2), created_at: at(20) },
            { id: 1, environment: 'qa', sha: sha(1), created_at: at(30) },
        ],
        statuses: { 1: [{ state: 'success', created_at: at(29) }], 2: [{ state: 'success', created_at: at(19) }] },
        commits: { [sha(1)]: 'feat: ABC-7 first part', [sha(2)]: 'feat: ABC-7 second part\n\nChange: TSK-57' },
        tags: [{ name: 'v1.0.0', commit: { sha: sha(1) } }, { name: 'v1.1.0', commit: { sha: sha(2) } }],
        compare: () => ({ ahead_by: 1, behind_by: 0 }),
        trees: { [`tree-${sha(1)}`]: tree({ 'src/a.js': '1' }), [`tree-${sha(2)}`]: tree({ 'src/a.js': '2' }), [sha(2)]: tree({ 'docs/project/changes/CHG-12/plan.md': 'p', 'docs/project/changes/CHG-12/release.yaml': 'r' }) },
        // F1: a change kept in the repo, its task named by the test deployment's commit.
        fileCommits: { 'docs/project/changes': [sha(2)] },
        files: { [sha(2)]: {
            'docs/project/changes/CHG-12/plan.md': '---\nartifact: plan\nchange: CHG-12\ntasks: [TSK-57]\n---\n\n- TSK-57: Retry endpoint (in_progress)\n',
            // G1.3 repo mode: the change's release plan, read with it and validated by the contract's schema.
            'docs/project/changes/CHG-12/release.yaml': 'change: CHG-12\nmvp: { release: R1 }\nreleases:\n  - { id: R1, name: MVP, tasks: [TSK-57] }\nflags:\n  - { key: payment-retry, tasks: [TSK-57], remove_by: 2026-12-31, rollout: [{ stage: internal, min_days: 3 }, { stage: "100%" }] }\n',
        } },
    };
    const { app: githubApp, publicKey } = testGitHubApp();
    const github = fakeGitHub(USERS, { publicKey, installations: { [ACME]: { account: { login: 'acme', type: 'Organization' }, repos: [] } }, repos: { 'acme/web': web } });
    const fetch = (url, init) => (/^https:\/\/(auth|api)\.atlassian\.com\//.test(url) ? atlassian.handler(url, init) : github(url, init));
    const app = buildApp({ pool, auth: AUTH, githubApp, atlassian: ATLASSIAN, fetch });
    t.after(() => app.close());

    const alice = await signIn(app, 'alice');
    const tenantId = (await app.inject({ method: 'POST', url: '/tenants', cookies: { sid: alice }, payload: { name: 'Acme' } })).json().tenant.id;
    await connectPdiForTest(pool, tenantId);
    const call = (method, url, payload) => app.inject({ method, url: `/tenants/${tenantId}${url}`, cookies: { sid: alice }, payload });
    const start = await call('GET', '/jira/connect');
    const state = new URL(start.headers.location).searchParams.get('state');
    const cookie = start.cookies.find((c) => c.name === 'jira_connect').value;
    assert.strictEqual((await app.inject({ method: 'GET', url: `/auth/atlassian/callback?code=c1&state=${state}`, cookies: { sid: alice, jira_connect: cookie } })).statusCode, 302);
    assert.strictEqual((await call('PUT', '/jira/boards', { boardIds: [10] })).statusCode, 200);
    assert.strictEqual((await call('POST', '/jira/sync')).statusCode, 200);

    await withScope(pool, { tenantId }, async (c) => {
        await c.query("INSERT INTO github_installations (tenant_id, installation_id, account_login, account_type) VALUES ($1, $2, 'acme', 'Organization')", [tenantId, ACME]);
        await c.query("INSERT INTO tracked_repos (tenant_id, repo_id, installation_id, full_name) VALUES ($1, 1, $2, 'acme/web')", [tenantId, ACME]);
    });
    await syncAll({ pool, app: githubApp, fetch, now: NOW });

    const run = loadFrontend(app, tenantId, alice);
    await run(`(async () => {
        state = await loadData();
        state.selectedPi = state.jiraIndex.currentPi;
        state.jiraIssues = await loadJiraIssuesForPi(state.selectedPi);
    })()`);
    const ev = (code) => JSON.parse(JSON.stringify(run(code)));

    assert.strictEqual(ev('state.selectedPi'), 'PI-27.3');
    assert.deepStrictEqual(ev('state.jiraIssues.map(i => i.key).sort()'), ['ABC-1', 'ABC-8', 'ABC-9']);
    assert.strictEqual(ev('jiraIssueUrl("ABC-1")'), 'https://acme.atlassian.net/browse/ABC-1');
    const component = ev('state.componentsOrder[0].name');
    const level = (key, env) => ev(`issueStatusForEnv(state.jiraIssues.find(i => i.key === ${JSON.stringify(key)}), ${JSON.stringify(env)}).level`);

    // subtaskKeys + relatedIssues: the Story shipped through its sub-task's commits.
    assert.strictEqual(level('ABC-1', 'qa'), 'deployed_code_only');
    assert.strictEqual(level('ABC-1', 'prod'), 'none');
    // blockedByKeys: the Bug shipped in the Story that blocks it.
    assert.strictEqual(level('ABC-9', 'test'), 'deployed_code_only');
    assert.strictEqual(level('ABC-8', 'test'), 'none');
    // F1: the Changes increment; the change counts its task's commits (subtaskKeys).
    await run(`(async () => { state.jiraIssues = await loadJiraIssuesForPi('@changes'); })()`);
    assert.strictEqual(ev(`incrementLabel('@changes')`), 'Changes (repo)');
    assert.deepStrictEqual(ev('state.jiraIssues.map(i => [i.key, i.type, i.epicKey]).sort()'), [['CHG-12', 'Epic', null], ['TSK-57', 'Story', 'CHG-12']]);
    assert.strictEqual(level('CHG-12', 'test'), 'deployed_code_only');
    assert.strictEqual(level('CHG-12', 'prod'), 'none');
    assert.match(ev('jiraIssueUrl("TSK-57")'), /^https:\/\/github\.com\/acme\/web\/blob\/[0-9a-f]{40}\/docs\/project\/changes\/CHG-12\/plan\.md$/);
    await run(`(async () => { state.jiraIssues = await loadJiraIssuesForPi(state.selectedPi); })()`);
    const plan = ev('releasePlanModel().groups.find(g => g.key === "CHG-12")');
    assert.deepStrictEqual([plan.mvp, plan.lines.map((l) => [l.id, l.items.map((i) => [i.key, i.title, i.prodLevel])]), plan.flags.map((f) => [f.key, f.status, f.removeBy]), plan.problems],
        ['R1', [['R1', [['TSK-57', 'Retry endpoint', 'none']]]], [['payment-retry', 'not_started', '2026-12-31']], []]);
    // releasePlan (G1.3): the release:R1 label is a line; the Release plan tab reads it with the item's PROD status.
    assert.deepStrictEqual(ev('releasePlanModel().groups.filter(g => g.key !== "CHG-12").map(g => g.lines.map(l => [l.id, l.items.map(i => [i.key, i.prodLevel, i.subtaskKeys])]))'),
        [[['R1', [['ABC-1', 'none', ['ABC-7']]]]]]);

    // version / resolvedRef and driftBehind on each environment's latest record, read by the matrix.
    assert.strictEqual(ev(`currentVersion(${JSON.stringify(component)}, 'qa').version`), 'v1.0.0');
    assert.strictEqual(ev(`currentVersion(${JSON.stringify(component)}, 'test').version`), 'v1.1.0');
    // The drift panel (S3a) turns it into an item whose "Show diff" carries what the modal reads.
    const drift = ev(`stageDriftItems().filter(i => i.component === ${JSON.stringify(component)})`);
    assert.deepStrictEqual(drift.map((i) => [i.from, i.to]), [['test', 'qa']], 'only QA differs; the newest stage has nothing before it');
    assert.match(drift[0].title, /TEST and QA differ in/);
    assert.strictEqual(drift[0].modal.behind, 1);
    assert.match(drift[0].modal.diff, /src\/a\.js/, 'the file diff reaches the drift modal');
    assert.match(ev(`String(DriftDiffButton(${JSON.stringify(drift[0].modal)}))`), /data-behind="1"/);

    // issueDeployments outlives retention: with no live deployment records the Story still counts as on qa.
    run('state.deployments = []');
    assert.strictEqual(level('ABC-1', 'qa'), 'deployed_code_only');
    assert.strictEqual(level('ABC-9', 'test'), 'deployed_code_only');
});
