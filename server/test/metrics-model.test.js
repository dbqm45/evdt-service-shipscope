const { test } = require('node:test');
const assert = require('node:assert');
const { distinctDeployments, DUPLICATE_WINDOW_MS } = require('../lib/metrics-model');

const d = (id, at, extra = {}) => ({ id, component: 'api', environment: 'prod', status: 'success', resolvedRef: 'v1.0.0', deployedAt: at, ...extra });

test('distinctDeployments: repeats of one component, environment and ref within the window count once', () => {
    const out = distinctDeployments([
        d(2, '2026-10-02T10:20:00Z'),
        d(1, '2026-10-02T10:00:00Z'),
        d(3, '2026-10-02T10:40:00Z'),
    ]);
    assert.deepStrictEqual(out.map((x) => x.id), [1], 'sorted by time, the first record stands for the group');
    assert.strictEqual(DUPLICATE_WINDOW_MS, 3_600_000);
});

test('distinctDeployments: another ref, service, environment, outcome or a later deploy is its own', () => {
    const out = distinctDeployments([
        d(1, '2026-10-02T10:00:00Z'),
        d(2, '2026-10-02T10:05:00Z', { resolvedRef: 'v1.0.1' }),
        d(3, '2026-10-02T10:06:00Z', { component: 'web' }),
        d(4, '2026-10-02T10:07:00Z', { environment: 'qa' }),
        d(5, '2026-10-02T10:08:00Z', { resolvedRef: 'v1.0.1', status: 'failed' }),
        d(6, '2026-10-02T12:00:00Z', { resolvedRef: 'v1.0.1' }),
    ]);
    assert.deepStrictEqual(out.map((x) => x.id), [1, 2, 3, 4, 5, 6]);
});

test('distinctDeployments: back to an earlier ref is a deploy; no ref or no date is never merged', () => {
    const out = distinctDeployments([
        d(1, '2026-10-02T10:00:00Z'),
        d(2, '2026-10-02T10:10:00Z', { resolvedRef: 'v1.0.1' }),
        d(3, '2026-10-02T10:20:00Z'),
        d(4, '2026-10-02T10:30:00Z', { resolvedRef: null, version: null }),
        d(5, '2026-10-02T10:31:00Z', { resolvedRef: null, version: null }),
        d(6, null),
    ]);
    assert.deepStrictEqual(out.map((x) => x.id), [1, 2, 3, 4, 5]);
});

test('distinctDeployments: the version stands in for a missing ref; a repeat\'s rollback is kept', () => {
    const out = distinctDeployments([
        d(1, '2026-10-02T10:00:00Z', { resolvedRef: null, version: '1.2.0' }),
        d(2, '2026-10-02T10:01:00Z', { resolvedRef: null, version: '1.2.0', rollback: { toRef: 'abc' } }),
    ]);
    assert.deepStrictEqual(out.map((x) => x.id), [1]);
    assert.deepStrictEqual(out[0].rollback, { toRef: 'abc' });
    assert.deepStrictEqual(distinctDeployments([]), []);
});
