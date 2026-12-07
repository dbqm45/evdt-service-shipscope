const { test } = require('node:test');
const assert = require('node:assert');
const {
    mapEnvironment, needsConfirmation, extractIssueKeys, extractCommitType, pickLatestStatus, computeDeployDurationMs,
    buildDeploymentPlan, computeNextCursor, issuesFromMessages, trustedRunUrl,
} = require('../lib/deployment-logic');

// Same cases as the file-based sync's test/deployment-records.test.js, which these functions were ported from.

test('environmentFor: the repo\'s map first (without case, skip = not tracked), else the default rule; seen names kept once', () => {
    const { environmentFor, mergeSeenEnvironments, MAX_SEEN_ENVIRONMENTS } = require('../lib/deployment-logic');
    const map = { Staging: 'qa', 'prod-eu': 'skip', live: 'prod' };
    assert.strictEqual(environmentFor('staging', map), 'qa');
    assert.strictEqual(environmentFor('PROD-EU', map), null);
    assert.strictEqual(environmentFor('live', map), 'prod');
    assert.strictEqual(environmentFor('production', map), 'prod', 'not listed: the default rule');
    assert.strictEqual(environmentFor('preprod', {}), null);
    assert.deepStrictEqual(mergeSeenEnvironments(['qa'], ['QA', 'prod', ' prod ', '', null]), ['qa', 'prod']);
    assert.strictEqual(mergeSeenEnvironments([], Array.from({ length: 80 }, (_, i) => `e${i}`)).length, MAX_SEEN_ENVIRONMENTS);
});

test('mapEnvironment: never maps pre-prod to prod, drops unknown environments', () => {
    assert.strictEqual(mapEnvironment('production'), 'prod');
    assert.strictEqual(mapEnvironment(' PROD-eu '), 'prod');
    assert.strictEqual(mapEnvironment('qa'), 'qa');
    assert.strictEqual(mapEnvironment('dev'), 'test');
    for (const env of ['preprod', 'pre-prod', 'pre_prod', 'staging', '', undefined]) assert.strictEqual(mapEnvironment(env), null, String(env));

    for (const env of ['production-approval', 'prod_gate', 'Production (review)', 'prod-dry-run']) assert.strictEqual(mapEnvironment(env), null, `${env}: confirmed in Settings`);
    assert.strictEqual(mapEnvironment('production-eu-west'), 'prod');
    assert.strictEqual(mapEnvironment('reproduction-review'), null);
    assert.strictEqual(mapEnvironment('prod-reviewers'), 'prod', 'only whole words count');
});

test('needsConfirmation: a production-like name with a word of a step before it', () => {
    assert.strictEqual(needsConfirmation('production-approval'), true);
    assert.strictEqual(needsConfirmation('PROD_Gate'), true);
    assert.strictEqual(needsConfirmation('production'), false);
    assert.strictEqual(needsConfirmation('preprod-approval'), false, 'preprod is never prod anyway');
    assert.strictEqual(needsConfirmation('qa-approval'), false, 'no prod in the name');
    assert.strictEqual(needsConfirmation(''), false);
    assert.strictEqual(needsConfirmation(null), false);
});

test('issue keys and commit types from messages', () => {
    assert.deepStrictEqual(extractIssueKeys('ABC-1 and ABC-1, X-2, DEF-33'), ['ABC-1', 'DEF-33']);
    assert.strictEqual(extractCommitType('feat(web)!: x'), 'feat');
    assert.strictEqual(extractCommitType('docs: x'), null);
    assert.deepStrictEqual(issuesFromMessages(['feat: ABC-1', 'fix: ABC-2 and ABC-1', 'ABC-3']), {
        keys: ['ABC-1', 'ABC-2', 'ABC-3'],
        typesByKey: { 'ABC-1': 'fix', 'ABC-2': 'fix' },
    });
});

test('pickLatestStatus skips inactive to the real outcome; computeDeployDurationMs ignores inactive', () => {
    const statuses = [
        { state: 'inactive', created_at: '2026-10-01T12:00:00Z' },
        { state: 'success', created_at: '2026-10-01T10:05:00Z' },
        { state: 'in_progress', created_at: '2026-10-01T10:00:00Z' },
    ];
    assert.strictEqual(pickLatestStatus(statuses).state, 'success');
    assert.strictEqual(pickLatestStatus([{ state: 'queued' }]).state, 'queued');
    assert.strictEqual(pickLatestStatus([]), undefined);
    assert.strictEqual(computeDeployDurationMs(statuses), 5 * 60_000);
    assert.strictEqual(computeDeployDurationMs([statuses[1]]), null);
});

test('buildDeploymentPlan: blocks fresh pending deploys, skips stuck ones and unknown envs, orders by status time', () => {
    const now = Date.parse('2026-10-10T12:00:00Z');
    const deployments = [
        { id: 1, environment: 'prod', sha: 'a', created_at: '2026-10-10T10:00:00Z' },
        { id: 2, environment: 'prod', sha: 'b', created_at: '2026-10-10T09:00:00Z' },
        { id: 3, environment: 'qa', sha: 'c', created_at: '2026-10-10T11:00:00Z' },        // pending, fresh
        { id: 4, environment: 'qa', sha: 'd', created_at: '2026-10-07T11:00:00Z' },        // pending, 3 days
        { id: 5, environment: 'staging', sha: 'e', created_at: '2026-10-10T11:00:00Z' },
    ];
    const statusesById = {
        1: [{ state: 'success', created_at: '2026-10-10T10:01:00Z' }],
        2: [{ state: 'error', created_at: '2026-10-10T09:01:00Z' }],
        3: [{ state: 'in_progress', created_at: '2026-10-10T11:00:00Z' }],
    };
    const { plan, blockedIds, skipped } = buildDeploymentPlan(deployments, statusesById, { now, stuckMaxAgeHours: 48, previousShaByEnv: { prod: 'z' } });
    assert.deepStrictEqual(plan.map((p) => [p.dep.id, p.status, p.previousSha]), [[2, 'failed', 'z'], [1, 'success', 'z']]);
    assert.deepStrictEqual(blockedIds, [3]);
    assert.deepStrictEqual(skipped, [{ id: 4, reason: 'stuck' }, { id: 5, reason: 'environment' }]);
});

test('computeNextCursor never advances past a blocked id', () => {
    assert.strictEqual(computeNextCursor([{ id: 11 }, { id: 12 }, { id: 13 }], [12], 10), 11);
    assert.strictEqual(computeNextCursor([{ id: 11 }, { id: 13 }], [], 10), 13);
    assert.strictEqual(computeNextCursor([], [], 10), 10);
});

test('trustedRunUrl: only a workflow run of this repository on github.com becomes a link', () => {
    const ok = ['https://github.com/acme/web/actions/runs/123', 'https://github.com/Acme/Web/actions/runs/123/job/456',
        'https://github.com/acme/web/actions/runs/123/attempts/2', 'https://github.com/acme/web/actions/runs/123?check_suite_focus=true'];
    for (const url of ok) assert.strictEqual(trustedRunUrl(url, 'acme/web'), url, url);
    const bad = ['javascript:alert(1)', 'https://github.com/other/repo/actions/runs/123', 'https://github.com@evil.example/acme/web/actions/runs/1',
        'https://evil.example/acme/web/actions/runs/1', 'http://github.com/acme/web/actions/runs/1', 'https://github.com/acme/web/actions/runs/abc',
        'https://github.com/acme/web/pulls', 'https://github.com/acme/web/actions/runs/1 x', '', null, 42];
    for (const url of bad) assert.strictEqual(trustedRunUrl(url, 'acme/web'), null, String(url));
    assert.strictEqual(trustedRunUrl('https://github.com/acme/web/actions/runs/1', null), null);
});

test('buildDeploymentPlan: keeps log_url only when it is a run of the repository', () => {
    const deployments = [{ id: 1, environment: 'prod', sha: 'a', created_at: '2026-10-16T10:00:00Z' }, { id: 2, environment: 'prod', sha: 'b', created_at: '2026-10-16T11:00:00Z' }];
    const statusesById = {
        1: [{ state: 'success', created_at: '2026-10-16T10:01:00Z', log_url: 'https://github.com/acme/web/actions/runs/7' }],
        2: [{ state: 'success', created_at: '2026-10-16T11:01:00Z', log_url: 'javascript:alert(document.cookie)' }],
    };
    const { plan } = buildDeploymentPlan(deployments, statusesById, { now: Date.parse('2026-10-16T12:00:00Z'), stuckMaxAgeHours: 48, fullName: 'acme/web' });
    assert.deepStrictEqual(plan.map((p) => p.workflowRunUrl), ['https://github.com/acme/web/actions/runs/7', null]);
});

test('firstCommitDates (G3): each key\'s earliest author date among the commits; a missing or bad date is left out', () => {
    const { firstCommitDates } = require('../lib/deployment-logic');
    assert.deepStrictEqual(firstCommitDates([
        { commit: { message: 'feat: retry\n\nChange: TSK-57', author: { date: '2026-10-03T10:00:00Z' } } },
        { commit: { message: 'fix: TSK-57 and TSK-58', author: { date: '2026-10-01T09:30:00Z' } } },
        { commit: { message: 'TSK-58 tests', author: { date: '2026-10-02T00:00:00+02:00' } } },
        { commit: { message: 'TSK-59 no date' } },
        { commit: { message: 'TSK-60 bad date', author: { date: 'yesterday' } } },
        { commit: null },
        'not a commit',
    ]), { 'TSK-57': '2026-10-01T09:30:00.000Z', 'TSK-58': '2026-10-01T09:30:00.000Z' });
    assert.deepStrictEqual(firstCommitDates(undefined), {});
});
