// The service API's PROD metrics, the pure part (lib/service-api.js serviceMetrics()): repeated records of one
// deployment counted once, as the deployment history groups them (docs/app-technical-timeline.js).

// How long after a counted deployment another record of the same service, environment, ref and outcome is a repeat
// of it (a re-run workflow, a second Deployment created by the same pipeline), not a new deployment.
const DUPLICATE_WINDOW_MS = 60 * 60_000;

/**
 * The deployments that count, oldest first: a record of the same component and environment, with the same ref
 * (`resolvedRef`, else `version`) and the same outcome (failed or not) as the counted record just before it there,
 * within `windowMs` of it, is left out; a rollback among the left-out records marks the counted one.
 *
 * @param {Array<{ component: string, environment: string, status: string, deployedAt: string, version?: string|null, resolvedRef?: string|null, rollback?: object|null }>} deployments
 * @param {number} [windowMs]
 * @returns {Array<object>} the counted records (copies where a rollback was carried over)
 */
function distinctDeployments(deployments, windowMs = DUPLICATE_WINDOW_MS) {
    const out = [];
    const last = new Map();
    const sorted = deployments.filter((d) => d.deployedAt).sort((a, b) => new Date(a.deployedAt) - new Date(b.deployedAt));
    for (const d of sorted) {
        const stream = `${d.component}\u0000${d.environment}`;
        const ref = d.resolvedRef || d.version || null;
        const failed = d.status === 'failed';
        const at = new Date(d.deployedAt).getTime();
        const prev = last.get(stream);
        if (prev && ref && prev.ref === ref && prev.failed === failed && at - prev.at <= windowMs) {
            if (d.rollback && !out[prev.index].rollback) out[prev.index] = { ...out[prev.index], rollback: d.rollback };
            continue;
        }
        last.set(stream, { ref, failed, at, index: out.length });
        out.push(d);
    }
    return out;
}

module.exports = { distinctDeployments, DUPLICATE_WINDOW_MS };
