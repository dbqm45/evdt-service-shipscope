// Tests docs/app-switcher.js (vm, a small stub DOM): the suite's app switcher, as DI Decision's (contract 0.38.0).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(){
    const ctx = { console, URL };
    vm.createContext(ctx);
    for (const f of ['app-html', 'app-switcher']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', `${f}.js`), 'utf8'), ctx);
    return ctx;
}

const ctx = load();
const APPS = [
    { app: 'di-admin', name: 'Admin Console', url: 'https://id.example.com/admin', access: true, mark: '/ui/mark-di-admin.svg' },
    { app: 'di-release', name: 'DI Release', url: 'https://release.example.com', access: true, mark: '/ui/mark-di-release.svg' },
    { app: 'di-channels', name: 'DI Channels', url: null, access: true, mark: '/ui/mark-di-channels.svg' },
    { app: 'di-definition', name: 'DI Definition', url: 'https://define.example.com', access: false, mark: '/ui/mark-di-definition.svg' },
    { app: 'new-app', name: 'New <b>"App"</b>', url: 'https://new.example.com', access: true, mark: null },
];
const menu = (apps = APPS, current = 'di-release') => String(ctx.SuiteSwitcher({ organization: 'acme', current, apps }));
const group = (out, label) => {
    const at = out.indexOf(`<div class="dis-switcher__label">${label}</div>`);
    if (at === -1) return '';
    const next = out.indexOf('<div class="dis-switcher__label">', at + 1);
    return out.slice(at, next === -1 ? undefined : next);
};

test('the menu: a grid button opening the suite\'s popover with the organization', () => {
    const out = menu();
    assert.match(out, /^<details class="dis-menu-pop suite-apps-menu"><summary class="settings-link suite-apps-button" aria-label="DI Suite applications" title="DI Suite applications"><svg /);
    assert.match(out, /<div class="dis-switcher"><div class="dis-switcher__head"><span class="dis-switcher__title">DI Suite<\/span><span class="dis-muted">acme<\/span><\/div><div class="dis-switcher__card">/);
    assert.ok(!/<script|on\w+=/i.test(out), 'no script and no inline handler (the pages\' Content-Security-Policy)');
});

test('"Your apps": the current one (no link) and those with a role and a page; the rest under "More in the suite" with why', () => {
    const out = menu();
    const mine = group(out, 'Your apps');
    const more = group(out, 'More in the suite');
    assert.match(mine, /<a class="dis-swtile" href="https:\/\/id\.example\.com\/admin" rel="noopener noreferrer"><span class="dis-mark-tile dis-mark-tile--lg" aria-hidden="true"><img src="\/ui\/mark-di-admin\.svg" alt=""><\/span><span class="dis-swtile__label">Admin Console<\/span><\/a>/);
    assert.match(mine, /<span class="dis-swtile is-current" aria-current="page"><span class="dis-mark-tile dis-mark-tile--lg" aria-hidden="true"><img src="\/ui\/mark-di-release\.svg" alt=""><\/span><span class="dis-swtile__label">DI Release<\/span><\/span>/);
    assert.ok(!mine.includes('href="https://release.example.com"'), 'the current application is not a link');
    // No mark: initials; a name is escaped.
    assert.match(mine, /aria-hidden="true">N&lt;<\/span><span class="dis-swtile__label">New &lt;b&gt;&quot;App&quot;&lt;\/b&gt;<\/span>/);
    assert.match(more, /<span class="dis-swtile is-locked">.*DI Channels<\/span><span class="dis-swtile__note">No page here<\/span><\/span>/);
    assert.match(more, /<span class="dis-swtile is-locked">.*DI Definition<\/span><span class="dis-swtile__note">No access<\/span><\/span>/);
    assert.ok(!more.includes('define.example.com'), 'no link where the person has no role');
});

test('the current application is always there; with nothing else the second group is left out', () => {
    const out = menu([], 'di-release');
    assert.match(group(out, 'Your apps'), /is-current" aria-current="page"><span class="dis-mark-tile dis-mark-tile--lg" aria-hidden="true">DR<\/span><span class="dis-swtile__label">DI Release<\/span>/);
    assert.strictEqual(group(out, 'More in the suite'), '');
});

test('only safe addresses and this server\'s own marks', () => {
    const out = menu([
        { app: 'x-one', name: 'One', url: 'javascript:alert(1)', access: true, mark: 'https://evil.example.com/x.svg' },
        { app: 'x-two', name: 'Two', url: 'https://user:pw@evil.example.com', access: true, mark: '/ui/../secret.svg' },
        { app: 'x-three', name: 'Three', url: 'http://localhost:5173/', access: true, mark: null },
    ]);
    assert.ok(!out.includes('javascript:') && !out.includes('evil.example.com') && !out.includes('secret'), out);
    assert.match(out, /href="http:\/\/localhost:5173\/"/);
    assert.strictEqual(ctx.suiteAppUrl('http://example.com'), null);
    assert.strictEqual(ctx.suiteAppInitials('DI Release Control'), 'DR');
});

function fakeDoc(){
    const head = [];
    const listeners = {};
    return {
        head: { appendChild: (el) => head.push(el) },
        headLinks: head,
        listeners,
        createElement: (tag) => ({ tag }),
        querySelector: (sel) => head.find((el) => sel === `link[href="${el.href}"]`) || null,
        addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
        fire: (type, event) => (listeners[type] || []).forEach((fn) => fn(event)),
    };
}

function fakeSlot(){
    const menuEl = { open: true, removeAttribute(name) { if (name === 'open') this.open = false; }, contains: (t) => t === 'inside' };
    return { hidden: true, innerHTML: '', menu: menuEl, querySelector: () => menuEl };
}

test('initSuiteSwitcher: asks the workspace\'s /suite-apps, links the stylesheet once, shows the menu, closes on Escape or outside', async () => {
    const doc = fakeDoc();
    const slot = fakeSlot();
    const asked = [];
    const fetchImpl = async (url, init) => {
        asked.push([url, init.credentials]);
        return { ok: true, json: async () => ({ organization: 'acme', current: 'di-release', apps: APPS }) };
    };
    assert.strictEqual(await ctx.initSuiteSwitcher({ tenantId: 't-1', slot, fetchImpl, doc }), true);
    assert.deepStrictEqual(asked, [['/api/tenants/t-1/suite-apps', 'same-origin']]);
    assert.strictEqual(slot.hidden, false);
    assert.match(String(slot.innerHTML), /dis-switcher/);
    assert.deepStrictEqual(doc.headLinks.map((l) => [l.rel, l.href]), [['stylesheet', '/ui/suite-menu.css']]);
    await ctx.initSuiteSwitcher({ tenantId: 't-1', slot: fakeSlot(), fetchImpl, doc });
    assert.strictEqual(doc.headLinks.length, 1, 'the stylesheet is linked once');

    doc.fire('click', { target: 'inside' });
    assert.strictEqual(slot.menu.open, true);
    doc.fire('click', { target: 'outside' });
    assert.strictEqual(slot.menu.open, false);
    slot.menu.open = true;
    doc.fire('keydown', { key: 'Escape' });
    assert.strictEqual(slot.menu.open, false);
});

test('initSuiteSwitcher: no menu and no stylesheet without a list, a workspace or the network', async () => {
    const answers = [
        async () => ({ ok: true, json: async () => ({ apps: null }) }),
        async () => ({ ok: false, status: 401, json: async () => ({}) }),
        async () => { throw new TypeError('fetch failed'); },
        async () => ({ ok: true, json: async () => ({ organization: 'acme', current: 'di-release', apps: [{ app: 'x' }] }) }),
    ];
    for (const fetchImpl of answers) {
        const doc = fakeDoc();
        const slot = fakeSlot();
        assert.strictEqual(await ctx.initSuiteSwitcher({ tenantId: 't-1', slot, fetchImpl, doc }), false);
        assert.strictEqual(slot.hidden, true);
        assert.strictEqual(doc.headLinks.length, 0);
    }
    let called = false;
    assert.strictEqual(await ctx.initSuiteSwitcher({ tenantId: null, slot: fakeSlot(), fetchImpl: async () => { called = true; }, doc: fakeDoc() }), false);
    assert.strictEqual(called, false, 'nothing asked outside a workspace (file://, the sample data)');
});

test('the dashboard and the settings page both load it and have the slot', () => {
    const index = fs.readFileSync(path.join(__dirname, '..', 'docs', 'index.html'), 'utf8');
    const settings = fs.readFileSync(path.join(__dirname, '..', 'server', 'ui', 'settings.html'), 'utf8');
    assert.match(index, /<script src="app-switcher\.js"><\/script>/);
    assert.match(settings, /<script src="\/ui\/app-switcher\.js"><\/script>/);
    for (const page of [index, settings]) assert.match(page, /<div class="suite-apps" id="suiteApps" hidden><\/div>/);
    // The grid icon is the pinned copy's.
    const grid = fs.readFileSync(path.join(__dirname, '..', 'docs', 'design', 'icons', 'grid.svg'), 'utf8');
    const shapes = (svg) => svg.match(/<circle [^>]+\/>/g).join('');
    assert.strictEqual(shapes(String(ctx.SuiteSwitcher({ organization: 'acme', current: 'di-release', apps: [] }))), shapes(grid));
});
