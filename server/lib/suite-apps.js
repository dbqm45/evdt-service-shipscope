const { validate } = require('./json-schema-lite');
const APPLICATIONS_SCHEMA = require('../schemas/applications.v0.38.0.schema.json');

// The app switcher's list (contract 0.38.0, dbqm45/di-contract contract/applications.schema.json): the suite's identity
// service answers GET /api/suite/applications?organization=<alias>&sub=<person> to an application's service account
// (client_credentials, role di-identity:applications-reader). The identity API shares the issuer's host (Caddy routes
// /api/* there), so its address is the issuer's origin; nothing comes from a request.

const TIMEOUT_MS = 3000;
const MAX_BYTES = 64 * 1024;
const CACHE_MS = 5 * 60 * 1000;
const FAILURE_CACHE_MS = 60 * 1000;
const DISCOVERY_MS = 60 * 60 * 1000;
const TOKEN_MARGIN_S = 30;
const MAX_PEOPLE = 500;
const SUB = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;

class SuiteAppsError extends Error {}

/**
 * The applications list of one person in one organization, or null when it cannot be had: no suite, a person or
 * organization that is not the suite's, the identity service down, refusing or answering outside the contract. Never
 * throws; a failure is logged (without a token or a value) and remembered for a minute, a list for five.
 *
 * @param {{ suite: { issuer: string, clientId: string, clientSecret: string }, fetch?: typeof fetch, now?: () => number,
 *   log?: (msg: string, fields?: object) => void }} input  `now` in ms
 * @returns {{ forPerson: (input: { organization: string|null, sub: string|null }) => Promise<{ organization: string,
 *   applications: { app: string, name: string, url: string|null, access: boolean }[] }|null>, applicationsUrl: string }}
 */
function createSuiteApps({ suite, fetch: fetchImpl = fetch, now = Date.now, log = () => {} }) {
    const issuer = suite.issuer;
    const applicationsUrl = `${new URL(issuer).origin}/api/suite/applications`;
    const cache = new Map();
    let discovery = null;
    let token = null;

    const request = async (url, init = {}) => {
        const res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', ...(init.headers || {}) } });
        const text = await res.text();
        if (Buffer.byteLength(text) > MAX_BYTES) throw new SuiteAppsError(`${new URL(url).pathname} answered more than ${MAX_BYTES} bytes`);
        return { status: res.status, ok: res.ok, body: () => {
            try {
                return JSON.parse(text);
            } catch {
                throw new SuiteAppsError(`${new URL(url).pathname} answered something other than JSON`);
            }
        } };
    };
    const tokenEndpoint = async () => {
        if (discovery && now() - discovery.at < DISCOVERY_MS) return discovery.value;
        const res = await request(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
        if (!res.ok) throw new SuiteAppsError(`the identity service's metadata answered HTTP ${res.status}`);
        const meta = res.body();
        if (!meta || meta.issuer !== issuer) throw new SuiteAppsError('the identity service names another issuer');
        if (typeof meta.token_endpoint !== 'string') throw new SuiteAppsError("the identity service's metadata has no token_endpoint");
        discovery = { value: meta.token_endpoint, at: now() };
        return discovery.value;
    };
    const accessToken = async () => {
        if (token && now() < token.until) return token.value;
        const res = await request(await tokenEndpoint(), {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'client_credentials', client_id: suite.clientId, client_secret: suite.clientSecret }).toString(),
        });
        if (!res.ok) throw new SuiteAppsError(`the token endpoint answered HTTP ${res.status}`);
        const body = res.body();
        if (!body || typeof body.access_token !== 'string' || !body.access_token) throw new SuiteAppsError('the token endpoint sent no access token');
        const seconds = Number.isFinite(body.expires_in) ? body.expires_in : 60;
        token = { value: body.access_token, until: now() + Math.max(0, seconds - TOKEN_MARGIN_S) * 1000 };
        return token.value;
    };
    const fetchList = async (organization, sub) => {
        const url = `${applicationsUrl}?${new URLSearchParams({ organization, sub })}`;
        let res = await request(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
        // A token the identity service no longer takes (restarted, key rotated): one more try with a new one.
        if (res.status === 401) {
            token = null;
            res = await request(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
        }
        if (res.status === 404) return null; // not a member of that organization
        if (!res.ok) throw new SuiteAppsError(`the applications list answered HTTP ${res.status}`);
        const body = res.body();
        const problems = validate(APPLICATIONS_SCHEMA, body);
        if (problems.length) throw new SuiteAppsError(`the applications list breaks the contract (${problems.slice(0, 3).join('; ')})`);
        if (body.organization !== organization) throw new SuiteAppsError('the applications list is for another organization');
        return { organization: body.organization, applications: body.applications };
    };

    async function forPerson({ organization, sub }) {
        if (typeof organization !== 'string' || !ORGANIZATION.test(organization) || typeof sub !== 'string' || !SUB.test(sub)) return null;
        const key = `${organization}\n${sub}`;
        const hit = cache.get(key);
        if (hit && now() < hit.until) return hit.value;
        let value = null;
        let ttl = CACHE_MS;
        try {
            value = await fetchList(organization, sub);
        } catch (err) {
            ttl = FAILURE_CACHE_MS;
            log('suite applications list unavailable', { level: 'warn', reason: err instanceof SuiteAppsError ? err.message : (err && err.name) || 'error' });
        }
        if (cache.size >= MAX_PEOPLE) cache.delete(cache.keys().next().value);
        cache.set(key, { value, until: now() + ttl });
        return value;
    }

    return { forPerson, applicationsUrl };
}

module.exports = { createSuiteApps, SuiteAppsError, CACHE_MS, FAILURE_CACHE_MS };
