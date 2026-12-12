'use strict';
// The Content-Security-Policy of every page and asset the web service serves (DASHBOARD_HEADERS in web.js). Its own
// module, with no dependency, so browser-test/ checks the dashboard and the server's pages under this very policy.
// Scripts and styles come only from this server's files: no inline <script>, no inline event handler, no <style>
// block and no style attribute (sizes taken from data go through `data-w`/`data-h`, applySizes() in docs/app-html.js,
// which sets them through the DOM, which the policy allows). The font (Inter, docs/design/fonts/) is this server's
// own; fetch() goes only to this server.

/** @type {string[]} */
const DIRECTIVES = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
];

/** The header's value. @type {string} */
const CONTENT_SECURITY_POLICY = DIRECTIVES.join('; ');

module.exports = { CONTENT_SECURITY_POLICY, DIRECTIVES };
