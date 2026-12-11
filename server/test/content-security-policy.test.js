// The pages' Content-Security-Policy (lib/content-security-policy.js) allows scripts and styles only from the server's
// own files: every page, every piece of markup the scripts build and every page the server renders must do without
// inline <script>, inline event handlers, <style> blocks and style attributes, or the browser blocks them. Checked on
// the sources here; browser-test/ also loads the pages under the policy in Chromium.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildApp } = require('../web');
const { CONTENT_SECURITY_POLICY } = require('../lib/content-security-policy');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const files = (dir, re) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => re.test(f)).map((f) => `${dir}/${f}`);

test('pages have no inline <script> and every <script> has a src', () => {
    for (const page of [...files('docs', /^index\.html$/), ...files('server/ui', /\.html$/)]) {
        for (const tag of read(page).match(/<script\b[^>]*>/g) || []) assert.match(tag, /\bsrc="/, `${page}: ${tag}`);
    }
});

test('no inline event handler attributes in pages or in the markup scripts build', () => {
    for (const file of [...files('docs', /^(index\.html|app-[a-z-]+\.js)$/), ...files('server/ui', /\.(html|js)$/)]) {
        assert.doesNotMatch(read(file), /<[^>]*\son[a-z]+\s*=\s*["']/i, file);
        assert.doesNotMatch(read(file), /\son(click|change|input|submit|load|error)=\\?["']/i, file);
    }
});

test('no <style> block and no style attribute in pages, in the markup scripts build or in pages the server renders', () => {
    const sources = [
        ...files('docs', /^(index\.html|app-[a-z-]+\.js)$/), ...files('server/ui', /\.(html|js)$/),
        ...files('server/lib', /\.js$/), ...files('server/routes', /\.js$/),
    ];
    for (const file of sources) {
        // Comments may name the attribute; markup may not carry it.
        const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        assert.doesNotMatch(code, /<style\b/i, file);
        assert.doesNotMatch(code, /<[a-z][^>]*\sstyle\s*=/i, file);
    }
});

test('the header on the pages and their files: scripts and connections only from this server, no framing', async () => {
    const auth = { githubClientId: 'x', githubClientSecret: 'y', publicBaseUrl: 'http://localhost:3000', secureCookies: false };
    const app = buildApp({ pool: { query: async () => ({ rows: [] }) }, auth });
    const res = await app.inject({ method: 'GET', url: '/ui/app-switcher.js' });
    assert.equal(res.statusCode, 200);
    const directives = res.headers['content-security-policy'].split('; ');
    for (const d of ["default-src 'self'", "script-src 'self'", "connect-src 'self'", "font-src 'self'", "style-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) {
        assert.ok(directives.includes(d), d);
    }
    assert.ok(!directives.some((d) => /^(script|style)-src/.test(d) && d.includes('unsafe')), 'no inline or eval scripts, no inline styles');
    assert.equal(res.headers['content-security-policy'], CONTENT_SECURITY_POLICY);
    assert.ok(!directives.some((d) => /https?:/.test(d)), 'no other host, fonts included: the suite\'s Inter is served from here');
    const font = await app.inject({ method: 'GET', url: '/ui/design/fonts/inter-latin.woff2' });
    assert.equal(font.statusCode, 200);
    assert.equal(font.headers['content-security-policy'], res.headers['content-security-policy']);
    await app.close();
});
