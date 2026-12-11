/**
 * The first-run wizard's round trips (S3b, ui/start.js): its step 3 starts the GitHub App installation or the Jira
 * connection with `?from=start`; those routes remember the workspace in WIZARD_COOKIE, and where the round trip ends
 * (routes/auth.js after linking the installation, routes/jira.js after storing the connection) the admin goes back to
 * /t/<that workspace>/start instead of Settings. The cookie holds only the workspace's id and counts only for that
 * same workspace; the address is fixed, so the cookie can never redirect anywhere else.
 *
 * @param {{ baseCookie: object, STATE_TTL_SECONDS: number, UUID_PATTERN: RegExp, cookies: { WIZARD_COOKIE: string } }} ctx
 * @returns {{
 *   WIZARD_QUERY: object,
 *   rememberWizard: (reply: object, request: { params: { tenantId: string }, query?: { from?: string } }) => void,
 *   wizardDestination: (request: { cookies: object }, reply: object, tenantId: string) => string|null,
 * }}
 */
function wizardReturn(ctx) {
    const { baseCookie, STATE_TTL_SECONDS, UUID_PATTERN, cookies: { WIZARD_COOKIE } } = ctx;
    const cookie = { ...baseCookie, path: '/', maxAge: STATE_TTL_SECONDS };
    const WIZARD_QUERY = { type: 'object', additionalProperties: false, properties: { from: { type: 'string', enum: ['start'] } } };

    function rememberWizard(reply, request) {
        if (request.query && request.query.from === 'start') {
            reply.setCookie(WIZARD_COOKIE, request.params.tenantId, cookie);
        } else {
            // Started from Settings: an older wizard attempt must not pull this one into the wizard.
            reply.clearCookie(WIZARD_COOKIE, cookie);
        }
    }

    function wizardDestination(request, reply, tenantId) {
        const value = request.cookies && request.cookies[WIZARD_COOKIE];
        if (!value) return null;
        reply.clearCookie(WIZARD_COOKIE, cookie);
        return UUID_PATTERN.test(value) && value.toLowerCase() === String(tenantId).toLowerCase() ? `/t/${tenantId}/start` : null;
    }

    return { WIZARD_QUERY, rememberWizard, wizardDestination };
}

module.exports = { wizardReturn };
