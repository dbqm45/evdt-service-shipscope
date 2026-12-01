// The suite's connections summary (contract 0.29.0, lib/suite-connections.js): read by the suite's Admin Console, signed
// with SUITE_CONNECTIONS_SECRET, no session. Without the secret the route is not registered (404, decision DS2).
const { createLimiter } = require('../lib/request-limiter');
const { SuiteSignatureError, suiteSignatureValid, suiteConnections, ORGANIZATION_PATTERN } = require('../lib/suite-connections');

// Per client address, before the signature is checked: a burst, then one every two seconds.
const SUITE_RATE_LIMIT = { capacity: 30, refillPerSecond: 0.5 };

class SuiteRateLimitError extends Error {
    constructor(retryAfterSeconds) {
        super('Too many requests; slow down');
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ pool: import('pg').Pool, secret: string, app: string, tools: { github: boolean, jira: boolean }, rateLimit?: { capacity: number, refillPerSecond: number } }} options
 *   `app` is this application's client id in the suite's identity service (the answer's `app`); `tools` the tools this
 *   server is set up for
 */
function registerSuiteRoutes(app, { pool, secret, app: appId, tools, rateLimit = SUITE_RATE_LIMIT }) {
    const limiter = createLimiter(rateLimit);
    app.get('/api/suite/connections', {
        // Before validation, so an unsigned request learns nothing about its parameters.
        onRequest: async (request) => {
            const { ok, retryAfterSeconds } = limiter.take(request.ip || 'unknown');
            if (!ok) throw new SuiteRateLimitError(retryAfterSeconds);
            const valid = suiteSignatureValid({
                secret,
                timestamp: request.headers['x-di-timestamp'],
                signature: request.headers['x-di-signature'],
                pathWithQuery: request.raw.url,
            });
            if (!valid) throw new SuiteSignatureError();
        },
        schema: {
            querystring: {
                type: 'object', additionalProperties: false, required: ['organization'],
                properties: { organization: { type: 'string', pattern: ORGANIZATION_PATTERN.source } },
            },
        },
    }, async (request) => suiteConnections(pool, { organization: request.query.organization, app: appId, tools }));
}

module.exports = { registerSuiteRoutes, SuiteRateLimitError, SUITE_RATE_LIMIT };
