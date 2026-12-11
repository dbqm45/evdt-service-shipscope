// What accessibility.test.js and settings.test.js share: watching a page for Content-Security-Policy violations and
// errors, and running axe-core (WCAG 2.0/2.1 A and AA) on it. A violation of impact `serious` or `critical` fails;
// `moderate` and `minor` ones are only printed. axe is served from the page's own origin (`/__axe.js`), since the
// policy allows scripts only from there.

const assert = require('node:assert');
const fs = require('node:fs');

const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const AXE_PATH = '/__axe.js';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const FAILING = new Set(['serious', 'critical']);

/**
 * Answers `/__axe.js` on any origin the context opens, with the policy given, so `checkPage()` can load it.
 * @param {import('playwright').BrowserContext} context
 * @param {string} policy the Content-Security-Policy header value
 */
async function serveAxe(context, policy) {
    await context.route(`**${AXE_PATH}`, (route) => route.fulfill({
        status: 200, body: AXE, headers: { 'content-type': 'text/javascript; charset=utf-8', 'content-security-policy': policy },
    }));
}

/**
 * Starts collecting what the page reports: script errors, console errors (a 404 for a missing optional resource is
 * left out) and Content-Security-Policy violations, from before its first script runs.
 * @param {import('playwright').Page} page
 * @returns {Promise<string[]>} the errors, filled as they happen
 */
async function watchPage(page) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(m.text()); });
    await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI || ''} ${e.sample || ''}`.trim()));
    });
    return errors;
}

/**
 * Fails on anything the policy blocked, on errors, and on serious or critical axe violations; prints the rest.
 * @param {import('node:test').TestContext} t
 * @param {import('playwright').Page} page
 * @param {string[]} errors what watchPage() returned
 * @param {string} label names the page in messages
 */
async function checkPage(t, page, errors, label) {
    // Read before axe runs: axe adds <style> elements of its own, which the policy blocks (and the console reports) too.
    const csp = await page.evaluate(() => window.__cspViolations.slice());
    const pageErrors = errors.slice();
    await page.addScriptTag({ url: new URL(AXE_PATH, page.url()).href });
    const results = await page.evaluate(async (tags) => {
        const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')), count: v.nodes.length }));
    }, TAGS);
    // The <style> elements axe added are its own; take them out so a later check on the same page starts clean.
    await page.evaluate(() => { window.__cspViolations.length = 0; });
    const describe = (v) => `${v.impact} ${v.id} (${v.count}): ${v.help} — ${v.targets.join(' | ')}`;
    const minor = results.filter((v) => !FAILING.has(v.impact));
    if (minor.length) t.diagnostic(`${label}: ${minor.map(describe).join('; ')}`);
    assert.deepStrictEqual(csp, [], `${label}: blocked by the Content-Security-Policy`);
    assert.deepStrictEqual(pageErrors, [], `${label}: script or console errors`);
    assert.deepStrictEqual(results.filter((v) => FAILING.has(v.impact)).map(describe), [], `${label}: serious or critical accessibility problems`);
    errors.length = 0;
}

module.exports = { AXE, AXE_PATH, serveAxe, watchPage, checkPage };
