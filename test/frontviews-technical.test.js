// Unit + render tests for docs/app-technical.js, run in a vm with a small functional stub DOM and a
// frozen clock (FakeDate) so nothing depends on wall-clock time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DOCS = path.join(__dirname, '..', 'docs');
const FILES = ['app-html', 'app-icons', 'app-core', 'app-components', 'app-data', 'app-model', 'app-product', 'app-technical', 'app-technical-matrix', 'app-technical-timeline', 'app-technical-flags', 'app-release-notes', 'app-insights'];
const NOW = Date.parse('2026-10-09T12:20:00.000Z');
const DAY = 86400000;
const EVIL = '<img src=x onerror=alert(1)>';
const ago = (minutes, days = 0) => new Date(NOW - minutes * 60000 - days * DAY).toISOString();

class El {
    constructor(tag = 'div') {
        this.tagName = tag;
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.listeners = {};
        this.attrs = {};
        this._html = '';
        this.value = '';
        this.checked = false;
        this.textContent = '';
        this.className = '';
        this.title = '';
        this.height = 70;
        this.scrollTop = 0;
        this.classes = new Set();
        this.classList = {
            add: (...c) => c.forEach(x => this.classes.add(x)),
            remove: (...c) => c.forEach(x => this.classes.delete(x)),
            toggle: (c, on) => {
                const want = on === undefined ? !this.classes.has(c) : !!on;

                if (want) this.classes.add(c); else this.classes.delete(c);

                return want;
            },
            contains: c => this.classes.has(c),
        };
    }
    get innerHTML() { return this._html; }
    set innerHTML(v) { this._html = String(v); if (this._html === '') this.children = []; }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    fire(t, e = {}) { (this.listeners[t] || []).forEach(f => f.call(this, e)); }
    getBoundingClientRect() { return { height: this.height }; }
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    querySelectorAll(sel) { return this.qsa ? this.qsa(sel) : []; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function loadApp() {
    const els = {};
    class FakeDate extends Date {
        constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
        static now() { return NOW; }
    }
    const el = id => els[id] || (els[id] = new El());
    const ctx = {
        console, URLSearchParams, Date: FakeDate, Math, Map, Set, CSS: { escape: s => String(s) }, location: { search: '?insights=1' },
        localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }),
        document: {
            documentElement: new El(), body: new El(), getElementById: el, querySelector: () => null, querySelectorAll: () => [],
            addEventListener() {}, createElement: tag => new El(tag),
        },
    };

    vm.createContext(ctx);
    FILES.forEach(f => {
        const file = path.join(DOCS, `${f}.js`);

        vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
    });

    const ev = code => {
        const s = vm.runInContext(`JSON.stringify(${code})`, ctx);

        return s === undefined ? undefined : JSON.parse(s);
    };
    const run = code => vm.runInContext(code, ctx);
    const setState = o => run(`state = ${JSON.stringify({
        selectedPi: 'PI-27.3', selectedSprint: '', jiraIssues: [], deployments: [], flagsMeta: {}, flagStates: {}, flagStateHistory: [],
        issueDeployments: {}, issueStatusIndex: {}, componentsOrder: [], jiraBrowseUrl: 'https://jira.example/browse', jiraIndex: null, ...o,
    })}`);

    return { ctx, el, ev, run, setState, html: id => String(els[id].innerHTML) };
}

const dep = (o = {}) => ({ id: 1, component: 'evapl-service-frontend', environment: 'prod', status: 'success', version: 'v1.0.0', deployedAt: ago(0), deployedBy: 'Ann', ...o });
const flagEntry = (enabled, changedAt = ago(0)) => ({ enabled, changedAt, changedBy: 'bot' });
// Objects must be created inside the vm realm for instanceof/Array.isArray checks; JSON round trip does that.
const inCtx = (ctx, name, value) => vm.runInContext(`${name} = ${JSON.stringify(value)}`, ctx);

test('orderedComponents / componentMeta / applications helpers', () => {
    const { ev, setState } = loadApp();

    setState({ componentsOrder: [
        { name: 'b', application: ['EBO', 'EVP'] }, { name: 'a', application: [] }, { name: 'c', application: ['EBO'] }, { name: 'z' },
    ] });
    assert.deepEqual(ev("orderedComponents(['z','c','x','a','b','y'])"), ['b', 'a', 'c', 'z', 'x', 'y']);
    assert.equal(ev("componentMeta('c').application[0]"), 'EBO');
    assert.equal(ev("componentMeta('nope')"), null);
    assert.deepEqual(ev("applicationsForComponent('b')"), ['EBO', 'EVP']);
    assert.deepEqual(ev("applicationsForComponent('a')"), ['a']);
    assert.deepEqual(ev("applicationsForComponent('unknown')"), ['unknown']);
    assert.deepEqual(ev("orderedApplications(['q','EVP','a','EBO','z'])"), ['EBO', 'EVP', 'a', 'z', 'q']);

    setState({});
    assert.deepEqual(ev("orderedComponents(['b','a'])"), ['a', 'b']);
    assert.equal(ev("componentMeta('a')"), null);
    assert.deepEqual(ev("orderedApplications(['b','a'])"), ['a', 'b']);
});

test('componentsForIssue / applicationsForIssue combine flag links and deployment relatedIssues', () => {
    const { ev, setState } = loadApp();

    setState({
        componentsOrder: [{ name: 'fe', application: ['EBO'] }, { name: 'be' }],
        flagsMeta: { f: { jiraKeys: ['A-1'], components: ['fe'] } },
        deployments: [dep({ component: 'be', relatedIssues: ['A-1'] }), dep({ id: 2, component: 'fe' }), dep({ id: 3, component: 'fe', relatedIssues: ['A-1'] })],
    });
    assert.deepEqual(ev("componentsForIssue({ key: 'A-1' })").sort(), ['be', 'fe']);
    assert.deepEqual(ev("applicationsForIssue({ key: 'A-1' })").sort(), ['EBO', 'be']);
    assert.deepEqual(ev("componentsForIssue({ key: 'A-9' })"), []);
    assert.deepEqual(ev("componentsForIssue({ key: 'A-8', subtaskKeys: ['A-1'] })").sort(), ['be', 'fe'], 'a sub-task\'s deployments count');
    assert.deepEqual(ev("applicationsForIssue({ key: 'A-9' })"), ['Unassigned']);
});

test('issueIsReleasedToProd reflects released and code-only levels only', () => {
    const { ev, setState } = loadApp();

    setState({
        flagsMeta: { on: { jiraKeys: ['R-1'], components: ['c'] }, off: { jiraKeys: ['H-1'], components: ['c'] } },
        flagStates: { on: { prod: { build: flagEntry(true) } }, off: { prod: { build: flagEntry(false) } } },
        deployments: [dep({ component: 'c', relatedIssues: ['R-1', 'H-1', 'C-1'] })],
    });
    assert.equal(ev("issueIsReleasedToProd({ key: 'R-1' })"), true);
    assert.equal(ev("issueIsReleasedToProd({ key: 'H-1' })"), false);
    assert.equal(ev("issueIsReleasedToProd({ key: 'C-1' })"), true);
    assert.equal(ev("issueIsReleasedToProd({ key: 'N-1' })"), false);
});

test('componentKind derives a two-letter avatar from the naming convention', () => {
    const { ev } = loadApp();
    const kind = c => ev(`componentKind(${JSON.stringify(c)})`);

    assert.equal(kind('evapl-service-frontend'), 'FE');
    assert.equal(kind('x-service-FE'), 'FE');
    assert.equal(kind('x-service-backend'), 'BE');
    assert.equal(kind('x-service-be'), 'BE');
    assert.equal(typeof kind('evboweb-service-bff'), 'string');
    assert.equal(typeof kind('plainname'), 'string');
});

test('flagDivergesInEnv only fires when build and runtime-be disagree', () => {
    const { ev, setState } = loadApp();

    setState({ flagStates: {
        d: { prod: { build: flagEntry(true), 'runtime-be': flagEntry(false) } },
        s: { prod: { build: flagEntry(true), 'runtime-be': flagEntry(true) } },
        o: { prod: { build: flagEntry(true) } },
    } });
    assert.equal(ev("flagDivergesInEnv('d','prod')"), true);
    assert.equal(ev("flagDivergesInEnv('s','prod')"), false);
    assert.equal(ev("flagDivergesInEnv('o','prod')"), false);
    assert.equal(ev("flagDivergesInEnv('d','qa')"), false);
    assert.equal(ev("flagDivergesInEnv('missing','prod')"), false);
});

test('buildComponentRow: not deployed row escapes name, description and shows the flags-not-tracked icon', () => {
    const { run, setState } = loadApp();

    setState({ componentsOrder: [{ name: 'x-service-frontend', description: `d"${EVIL}`, featureFlagsIncluded: false }] });
    const row = run("buildComponentRow('x-service-frontend', 'qa')");

    assert.equal(row.className, 'comp-row');
    assert.ok(row.innerHTML.includes('not deployed'));
    assert.ok(!row.innerHTML.includes(EVIL));

    setState({ componentsOrder: [{ name: 'p', featureFlagsIncluded: null }] });
    const plain = run("buildComponentRow('p', 'qa')");

    assert.ok(plain.innerHTML.includes('not deployed'));
    assert.ok(!plain.innerHTML.includes(EVIL));
    assert.ok(row.innerHTML.length > plain.innerHTML.length);
});

test('buildComponentRow: the name\'s tooltip names the catalog\'s services and their owners (AN4), escaped', () => {
    const { run, setState } = loadApp();

    setState({ componentsOrder: [{ name: 'ev-platform', description: 'acme/ev-platform', services: [
        { service: 'charging-sessions', kind: 'backend', status: 'active', owner: { name: 'Marek' }, deputy: null },
        { service: 'document-processing', kind: 'worker', status: 'deprecated', owner: { name: EVIL }, deputy: { name: 'Ola' } },
    ] }] });
    const row = run("buildComponentRow('ev-platform', 'qa')");

    assert.equal(run("componentTitleText(componentMeta('ev-platform'))"),
        `acme/ev-platform\ncharging-sessions: Marek\ndocument-processing [deprecated]: ${EVIL}, deputy Ola`);
    assert.ok(row.innerHTML.includes('charging-sessions: Marek'));
    assert.ok(!row.innerHTML.includes(EVIL), 'an owner\'s name from the catalog is escaped');
    assert.equal(run('componentTitleText(null)'), '');
});

test('envCardHeaderHtml: the stage, its last deployment and the number of services', () => {
    const { run, setState } = loadApp();

    setState({ deployments: [dep({ component: 'a', environment: 'qa', deployedAt: ago(120) }), dep({ id: 2, component: 'b', environment: 'qa', deployedAt: ago(5) })] });
    const qa = String(run("envCardHeaderHtml('qa', ['a', 'b'])"));
    const test_ = String(run("envCardHeaderHtml('test', ['a'])"));

    assert.ok(qa.includes('env-chip env-chip-qa'));
    assert.ok(qa.includes('>QA<'));
    assert.ok(qa.includes('last deploy 5 min ago'), qa);
    assert.ok(qa.includes('2 services'));
    assert.ok(test_.includes('>test<'), 'TEST is written in lower case, as on the canvas');
    assert.ok(test_.includes('no deployments yet'));
    assert.ok(test_.includes('1 service') && !test_.includes('1 services'));
});

test('serviceStageState: one state per service and stage, from the newest deployment and its flags', () => {
    const { ev, setState } = loadApp();
    const v = s => ({ state: s, rollout: s === 'partial' ? 20 : null, enabled: s === 'on', changedAt: ago(0) });
    const kind = (c, e = 'prod') => (ev(`serviceStageState('${c}', '${e}')`) || {}).kind || null;

    setState({
        deployments: [
            dep({ id: 1, component: 'ok', version: '1.0.0', deployedAt: ago(60) }),
            dep({ id: 2, component: 'bad', version: '1.0.0', deployedAt: ago(60) }),
            dep({ id: 3, component: 'bad', version: '1.1.0', status: 'failed', deployedAt: ago(5) }),
            dep({ id: 4, component: 'back', version: '2.9.0', deployedAt: ago(0, 2) }),
            dep({ id: 5, component: 'back', version: '2.8.0', deployedAt: ago(5), rollback: { toRef: 'v2.8.0' } }),
            dep({ id: 6, component: 'on' }), dep({ id: 7, component: 'off' }), dep({ id: 8, component: 'mix' }),
        ],
        flagStatesByComponent: {
            f1: { prod: { on: v('on'), off: v('off'), mix: v('on') } },
            f2: { prod: { on: v('on'), off: v('off'), mix: v('partial') } },
        },
    });

    assert.equal(kind('ok'), 'deployed');
    assert.equal(kind('nowhere'), null);
    assert.equal(kind('ok', 'qa'), null);
    assert.deepEqual(ev("(({ kind, label, tone, note }) => ({ kind, label, tone, note }))(serviceStageState('bad', 'prod'))"),
        { kind: 'failed', label: 'Failed', tone: 'problem', note: '1.1.0 failed' });
    assert.deepEqual(ev("(({ kind, tone, note }) => ({ kind, tone, note }))(serviceStageState('back', 'prod'))"),
        { kind: 'rolledback', tone: 'problem', note: 'was 2.9.0' });
    assert.equal(kind('on'), 'released');
    assert.equal(ev("serviceStageState('on', 'prod').title"), 'Users see it — 2 flags: 2 on, 0 off');
    assert.equal(kind('off'), 'hidden');
    assert.equal(ev("serviceStageState('off', 'prod').tone"), 'neutral');
    assert.equal(kind('mix'), 'partial');
    assert.equal(ev("serviceStageState('mix', 'prod').title"), 'Some of it is visible — 2 flags: 1 on, 0 off, 1 partly on');

    // Only a failure with nothing successful before it: no version to compare, no note.
    setState({ deployments: [dep({ component: 'new', status: 'failed' })] });
    assert.deepEqual(ev("(({ kind, note }) => ({ kind, note }))(serviceStageState('new', 'prod'))"), { kind: 'failed', note: '' });

    // Data without per-service states: the flags whose metadata lists the service, read from the legacy slots.
    setState({ deployments: [dep({ component: 'svc' })], flagsMeta: { k: { components: ['svc'] }, other: { components: ['x'] } },
        flagStates: { k: { prod: { build: flagEntry(false) } } } });
    assert.equal(kind('svc'), 'hidden');
    assert.equal(ev("serviceStageState('svc', 'prod').title"), 'Deployed, behind its flags — 1 flag: 0 on, 1 off');
});

test('buildComponentRow: a deployed row shows its version, notes and state pill, and opens Deployment history', () => {
    const { run, setState, el, ctx } = loadApp();
    let shown = null;

    setState({ deployments: [
        dep({ id: 1, component: 'c', version: `v1.2.3${EVIL}`, commitUrl: 'https://x/?a=1&b="2"', environment: 'qa', skippedEnv: 'test' }),
    ] });
    ctx.showView = v => { shown = v; };
    const row = run("buildComponentRow('c', 'qa', true)");

    assert.ok(row.innerHTML.includes('href="https://x/?a=1&amp;b=&quot;2&quot;"'));
    assert.ok(!row.innerHTML.includes(EVIL));
    assert.ok(row.innerHTML.includes('FE on, BE off · skipped TEST'));
    assert.ok(row.innerHTML.includes('dis-pill dis-pill--ok'));
    assert.ok(row.innerHTML.includes('Deployed'));
    assert.ok(!row.innerHTML.includes('<button'), 'the drift moved to the panel below the cards');
    assert.equal(row.dataset.status, 'success');
    assert.ok(!row.classes.has('comp-row-empty'));

    el('filterDeployRange').value = '7';
    row.onclick();
    assert.equal(el('filterEnv').value, 'qa');
    assert.equal(el('filterComponent').value, 'c');
    assert.equal(el('filterDeployRange').value, '');
    assert.equal(shown, 'history');

    setState({ deployments: [dep({ component: 'c', version: 'abc1234', environment: 'test' })] });
    const plain = run("buildComponentRow('c', 'test')");

    assert.ok(!plain.innerHTML.includes('<a href'));
    assert.ok(!plain.innerHTML.includes('FE on, BE off'));

    const empty = run("buildComponentRow('c', 'prod')");

    assert.ok(empty.classes.has('comp-row-empty'));
    assert.ok(empty.innerHTML.includes('not deployed'));
    assert.ok(!empty.innerHTML.includes('dis-pill'));
});

test('stageDriftItems: one item per service and stage that differs from the stage before, with what the modal takes', () => {
    const { ev, setState } = loadApp();

    setState({ componentsOrder: [{ name: 'b' }, { name: 'a' }], deployments: [
        dep({ id: 1, component: 'a', environment: 'prod', driftBehind: { behindEnv: 'qa', commitCount: 4, untestedIn: 'qa', untestedCommitCount: 1, diff: { files: 5, paths: ['x.js', 'y.js', 'z.js', 'w.js'], ignored: 0 } } }),
        dep({ id: 2, component: 'b', environment: 'qa', driftBehind: { behindEnv: 'test', diff: { unknown: true } } }),
        dep({ id: 3, component: 'b', environment: 'prod', version: 'v2.0.0', rollback: { toRef: 'v2.0.0' }, driftBehind: { behindEnv: 'qa', commitCount: 1, diff: { files: 1, paths: ['only.js'], ignored: 0 } } }),
        dep({ id: 4, component: 'a', environment: 'qa', driftBehind: { untestedIn: 'test', untestedCommitCount: 2 } }),
        dep({ id: 5, component: 'a', environment: 'test', driftBehind: null }),
    ] });
    const items = ev('stageDriftItems()');

    assert.deepEqual(items.map(i => `${i.component}:${i.from}->${i.to}`), ['b:test->qa', 'a:test->qa', 'b:qa->prod', 'a:qa->prod']);
    assert.equal(items[0].title, 'b: QA may differ from TEST');
    assert.equal(items[1].title, 'a: QA and TEST have different commits');
    assert.equal(items[1].detail, '2 commits apart in Git history.');
    assert.equal(items[2].title, 'b: QA and PROD differ in 1 file');
    assert.match(items[2].detail, /^only\.js\. PROD rolled back to v2\.0\.0 /);
    assert.equal(items[3].title, 'a: QA and PROD differ in 5 files');
    assert.equal(items[3].detail, 'x.js, y.js, z.js and 2 more.');
    assert.deepEqual(items[3].modal, { env: 'QA', behind: 4, skipped: 1, sameVersion: false, diff: JSON.stringify({ files: 5, paths: ['x.js', 'y.js', 'z.js', 'w.js'], ignored: 0 }), cellEnv: 'prod', component: 'a' });
});

test('stageFlagMismatches: "FE on, BE off" of every flag-linked key, loaded or not, one item per stage, services and flags', () => {
    const { ev, setState } = loadApp();
    const v = s => ({ state: s, rollout: null, enabled: s === 'on', changedAt: ago(0) });

    setState({
        componentsOrder: [{ name: 'web', flagCoverage: 'tracked', serviceType: 'FE' }, { name: 'api', flagCoverage: 'tracked', serviceType: 'BE' }],
        flagsMeta: { fe: { jiraKeys: ['K-1', 'K-2'], components: ['web'] }, be: { jiraKeys: ['K-1', 'K-2'], components: ['api'] } },
        deployments: [dep({ component: 'web', relatedIssues: ['K-1', 'K-2'] }), dep({ id: 2, component: 'api', relatedIssues: ['K-1'] })],
        flagStatesByComponent: { fe: { prod: { web: v('on') } }, be: { prod: { api: v('off') } } },
        jiraIssues: [{ key: 'K-3' }],
    });
    const items = ev('stageFlagMismatches()');

    assert.equal(items.length, 2, 'K-2 has no code on api: a different warning than K-1\'s');
    assert.deepEqual(items.map(i => [i.env, i.frontend, i.backend, i.backendGate, i.flags, i.issues]), [
        ['prod', 'web', 'api', 'off', ['fe'], ['K-1']],
        ['prod', 'web', 'api', 'absent', ['fe'], ['K-2']],
    ]);
    assert.equal(items[0].title, 'web shows a change api cannot serve on PROD');
    assert.equal(items[0].detail, 'fe is on for web, and off for api. Affects K-1.');
    assert.equal(items[1].detail, 'fe is on for web, and api does not have the code yet. Affects K-2.');

    // A loaded issue counts with its sub-tasks: a flag on SUB-1 warns for the Story that holds it.
    setState({
        componentsOrder: [{ name: 'web', flagCoverage: 'tracked', serviceType: 'FE' }, { name: 'api', flagCoverage: 'tracked', serviceType: 'BE' }],
        flagsMeta: { fe: { jiraKeys: ['SUB-1'], components: ['web'] }, be: { jiraKeys: ['SUB-1'], components: ['api'] } },
        deployments: [dep({ component: 'web', relatedIssues: ['SUB-1'] }), dep({ id: 2, component: 'api', relatedIssues: ['SUB-1'] })],
        flagStatesByComponent: { fe: { prod: { web: v('on') } }, be: { prod: { api: v('off') } } },
        jiraIssues: [{ key: 'ST-1', subtaskKeys: ['SUB-1'] }],
    });
    assert.deepEqual(ev('stageFlagMismatches().map(i => i.issues)'), [['ST-1', 'SUB-1']]);

    setState({});
    assert.deepEqual(ev('stageFlagMismatches()'), []);
});

test('renderDriftPanel / compareQaProd: the panel lists drift and warnings, narrows to QA → PROD and wires its buttons', () => {
    const { run, setState, el, html, ctx } = loadApp();
    const v = s => ({ state: s, rollout: null, enabled: s === 'on', changedAt: ago(0) });
    const opened = [];
    let scrolled = 0;

    setState({
        componentsOrder: [{ name: 'web', flagCoverage: 'tracked', serviceType: 'FE' }, { name: 'api', flagCoverage: 'tracked', serviceType: 'BE' }],
        flagsMeta: { fe: { jiraKeys: ['K-1'], components: ['web'] }, be: { jiraKeys: ['K-1'], components: ['api'] } },
        deployments: [
            dep({ component: 'web', relatedIssues: ['K-1'], driftBehind: { behindEnv: 'qa', diff: { files: 2, paths: ['a<b>.js'], ignored: 0 } } }),
            dep({ id: 2, component: 'api', relatedIssues: ['K-1'] }),
            dep({ id: 3, component: 'api', environment: 'qa', driftBehind: { behindEnv: 'test', diff: { files: 1, paths: ['q.js'], ignored: 0 } } }),
        ],
        flagStatesByComponent: { fe: { prod: { web: v('on') } }, be: { prod: { api: v('off') } } },
        jiraIssues: [{ key: 'K-1' }],
    });
    el('driftPanel').scrollIntoView = () => { scrolled++; };
    ctx.openDriftModal = m => opened.push(['modal', m]);
    ctx.openFlag = k => opened.push(['flag', k]);

    run('renderDriftPanel()');
    let out = html('driftPanel');

    assert.equal((out.match(/drift-item-files/g) || []).length, 2);
    assert.equal((out.match(/drift-item-flag/g) || []).length, 1);
    assert.ok(out.includes('a&lt;b&gt;.js'));
    assert.ok(out.includes('TEST → QA') && out.includes('QA → PROD'));
    assert.ok(!out.includes('data-drift-all'), 'nothing to reset while every stage is shown');

    run('compareQaProd()');
    out = html('driftPanel');
    assert.equal(scrolled, 1);
    assert.equal((out.match(/drift-item-files/g) || []).length, 1);
    assert.ok(!out.includes('TEST → QA'));
    assert.ok(out.includes('data-drift-all'));
    assert.ok(out.includes('data-open-flag="fe"'));

    const btn = dataset => { const b = { dataset }; b.closest = sel => (sel === Object.keys(dataset).map(k => `[data-${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}]`)[0] ? b : null); return b; };

    el('driftPanel').onclick({ target: btn({ driftDiff: '', env: 'QA', behind: '0', component: 'web' }) });
    el('driftPanel').onclick({ target: btn({ openFlag: 'fe' }) });
    assert.deepEqual(JSON.parse(JSON.stringify(opened)), [['modal', { env: 'QA', behind: '0', component: 'web' }], ['flag', 'fe']]);

    el('driftPanel').onclick({ target: btn({ driftAll: '' }) });
    assert.ok(html('driftPanel').includes('TEST → QA'), '"Show all stages" resets the scope');
    el('driftPanel').onclick({ target: null });

    setState({ deployments: [] });
    run('renderDriftPanel()');
    assert.ok(html('driftPanel').includes('Every stage runs the code the stage before it tested.'));
});

test('renderRecentDeploys: the five newest deployments, escaped, with their state and items', () => {
    const { run, setState, html } = loadApp();

    setState({ deployments: [
        dep({ id: 1, component: `c${EVIL}`, version: 'v1', deployedAt: ago(1), relatedIssues: ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'], durationMs: 95000 }),
        dep({ id: 2, component: 'f', status: 'failed', deployedAt: ago(2), deployedBy: null }),
        dep({ id: 3, component: 'r', rollback: { toRef: 'v0' }, deployedAt: ago(3), environment: 'qa' }),
        ...[4, 5, 6, 7].map(id => dep({ id, component: `old${id}`, deployedAt: ago(10 + id) })),
    ] });
    run('renderRecentDeploys()');
    const out = html('recentDeploys');

    assert.ok(!out.includes(EVIL));
    assert.ok(out.includes('A-1, A-2, A-3 +2'));
    assert.ok(out.includes('Failed') && out.includes('by unknown'));
    assert.ok(out.includes('Rollback') && out.includes('rollback by Ann'));
    assert.ok(out.includes('Succeeded'));
    assert.ok(out.includes('old4') && out.includes('old5') && !out.includes('old6') && !out.includes('old7'));
    assert.ok(out.includes('href="#history"'));

    setState({ deployments: [] });
    run('renderRecentDeploys()');
    assert.ok(html('recentDeploys').includes('No deployments yet.'));
});

test('openFlag opens the flag in the list below and scrolls to its row', () => {
    const { run, ctx } = loadApp();
    let scrolled = 0;
    let selector = null;

    ctx.renderFlags = () => {};
    ctx.document.querySelector = sel => { selector = sel; return { scrollIntoView: () => { scrolled++; } }; };
    run("openFlag('my-flag')");
    assert.equal(run("openFlagDetails.has('my-flag')"), true);
    assert.equal(selector, '.ff-row[data-flag="my-flag"]');
    assert.equal(scrolled, 1);
});

test('buildEnvCard: a head and one row per service, or a placeholder', () => {
    const { run, setState } = loadApp();

    setState({ deployments: [dep({ component: 'a', environment: 'test' })] });
    const empty = run("buildEnvCard('test', [])");

    assert.equal(empty.compRows.size, 0);
    assert.equal(empty.card.className, 'env-card env-card-test');
    assert.equal(empty.card.children[0].children[0].textContent, 'no deployments');

    const full = run("buildEnvCard('test', ['a', 'b'], new Set(['a']))");

    assert.equal(full.compRows.size, 2);
    assert.equal(full.card.children[0].children.length, 2);
    assert.ok(full.compRows.get('a').innerHTML.includes('FE on, BE off'));
    assert.ok(full.compRows.get('b').classes.has('comp-row-empty'));
});

test('renderMatrix builds three env cards with aligned rows, the drift panel and the recent deployments', () => {
    const { run, setState, el, html } = loadApp();

    setState({
        componentsOrder: [{ name: 'b' }, { name: 'a' }],
        deployments: [dep({ component: 'a', environment: 'test' }), dep({ id: 2, component: 'b', environment: 'prod' })],
    });
    run('renderMatrix()');
    const m = el('matrix');

    assert.equal(m.children.length, 3);
    m.children.forEach(card => {
        assert.equal(card.children[0].children.length, 2);
        card.children[0].children.forEach(r => assert.equal(r.style.height, '70px'));
    });
    assert.ok(html('driftPanel').includes('Drift between stages'));
    assert.ok(html('recentDeploys').includes('Recent deployments'));
});

test('openDriftModal: unknown and legacy states, singular file, ignored note and truncated path list', () => {
    const { run, el } = loadApp();
    const open = o => { run(`openDriftModal(${JSON.stringify(o)})`); return String(el('driftModal').innerHTML); };

    el('driftModal').showModal = () => {};

    let out = open({ env: 'TEST', diff: JSON.stringify({ unknown: true }) });
    assert.ok(out.includes('Unknown'));
    assert.ok(out.includes('What this does not show'));

    out = open({ env: 'TEST', behind: '2' });
    assert.ok(!out.includes('File comparison not available') && !out.includes('Diff to TEST</h4>'));

    out = open({ env: 'TEST', diff: JSON.stringify({ files: 1, paths: ['src/a.js'], ignored: 4 }) });
    assert.ok(out.includes('1 file differs'));
    assert.ok(out.includes('4 more ignored'));
    assert.ok(out.includes('src/a.js'));
    assert.ok(!out.includes('Git history'));

    out = open({ env: 'TEST', diff: JSON.stringify({ files: 30, paths: ['a', 'b'], ignored: 0 }) });
    assert.ok(out.includes('… and 28 more'));

    out = open({ env: 'TEST', diff: '{not json' });
    assert.ok(!out.includes('File comparison not available') && !out.includes('Diff to TEST</h4>'));
});

test('equalizeComponentRowHeights snaps rows to the tallest and skips single-row components', () => {
    const { run, ctx } = loadApp();
    const mk = h => { const r = new El(); r.height = h; return r; };
    const [a, b, c, solo] = [mk(70), mk(90), mk(80), mk(55)];

    ctx.map = new Map([['x', [a, b, c]], ['y', [solo]]]);
    run('equalizeComponentRowHeights(map)');
    assert.deepEqual([a, b, c].map(r => r.style.height), ['90px', '90px', '90px']);
    assert.equal(solo.style.height, undefined);
});

test('joinMeta drops falsy parts, separates the rest and escapes plain strings', () => {
    const { run } = loadApp();
    const out = String(run(`joinMeta([html\`<b>x</b>\`, null, '${EVIL}', '', html\`<i>y</i>\`])`));

    assert.equal(out.split('deploy-meta-dot').length - 1, 2);
    assert.ok(out.includes('&lt;img'));
    assert.equal(String(run('joinMeta([null])')), '');
});

test('renderChipsRow renders issue links and flag badges, or nothing', () => {
    const { run, setState } = loadApp();

    setState({});

    assert.equal(String(run('renderChipsRow([], {})')), '');
    assert.equal(String(run('renderChipsRow()')), '');

    const out = String(run(`renderChipsRow(['A-1', '${EVIL}'], { f1: true, f2: false })`));

    assert.ok(out.includes('browse/A-1"'));
    assert.ok(out.includes('f1: ON'));
    assert.ok(out.includes('f2: OFF'));
    assert.ok(!out.includes(EVIL));
    assert.ok(String(run("renderChipsRow(['A-1'])")).includes('issue-badge'));
    assert.ok(String(run("renderChipsRow(null, { f: true })")).includes('resolved-flag-badge'));
});

test('renderDeployCard: full record escapes hostile fields and merges attached flips', () => {
    const { run, ctx } = loadApp();

    inCtx(ctx, 'd', dep({
        component: EVIL, version: EVIL, deployedBy: EVIL, deployedByLogin: 'l"x', commitUrl: 'https://c/?a=1&b=2', manual: true,
        rollback: { toRef: EVIL }, workflowRunUrl: 'https://r/?x="1"', durationMs: 65000, relatedIssues: ['A-1'], resolvedFlags: { rf: true },
    }));
    const out = String(run("renderDeployCard(d, [{ key: 'flip', enabled: false }])"));

    assert.ok(!out.includes(EVIL));
    assert.ok(out.includes('1m 5s'));
    assert.ok(out.includes('rf: ON') && out.includes('flip: OFF'));
    assert.ok(out.includes('href="https://c/?a=1&amp;b=2"'));
});

test('renderDeployCard: minimal record has no optional badges', () => {
    const { run, ctx } = loadApp();

    inCtx(ctx, 'd', dep({ deployedByLogin: 'Ann' }));
    const out = String(run('renderDeployCard(d)'));

    assert.ok(!out.includes('rollback-badge') && !out.includes('run-badge'));
    assert.ok(!out.includes('deploy-chips'));
});

test('unionChips merges issues and flags across runs including flips', () => {
    const { ev, ctx } = loadApp();

    inCtx(ctx, 'runs', [
        dep({ id: 1, relatedIssues: ['A-1'], resolvedFlags: { f: true } }), dep({ id: 2, relatedIssues: ['A-1', 'A-2'] }), dep({ id: 3 }),
    ]);
    inCtx(ctx, 'flips', { 3: [{ key: 'g', enabled: true }, { key: 'f', enabled: false }] });
    const out = ev('unionChips(runs, flips)');

    assert.deepEqual(out.relatedIssues, ['A-1', 'A-2']);
    assert.equal(out.flagBadges.g, true);
});

test('renderDeployGroupCard: manual badge variants, open list and escaping', () => {
    const { run, ctx } = loadApp();
    const group = manual => ({
        kind: 'deploy-group', component: EVIL, version: EVIL, env: 'prod', key: 'k"1',
        runs: [
            dep({ id: 2, deployedBy: EVIL, deployedByLogin: 'login', manual: manual[0], rollback: { toRef: 'r' }, workflowRunUrl: 'https://w/', commitUrl: 'https://c/', relatedIssues: ['A-1'], durationMs: 5000 }),
            dep({ id: 1, manual: manual[1], deployedAt: ago(5) }),
        ],
    });
    const render = (g, open) => { inCtx(ctx, 'g', g); ctx.open = open; return String(run('renderDeployGroupCard(g, {}, open)')); };

    const all = render(group([true, true]), true);

    assert.ok(all.includes('deploy-group-list') && all.includes('deploy-group-item'));
    assert.ok(all.includes('2 deploys'));
    assert.ok(!all.includes(EVIL));
    assert.ok(all.includes('data-group-key="k&quot;1"'));

    const some = render(group([true, false]), false);

    assert.ok(some.includes('1 of 2'));
    assert.ok(!some.includes('deploy-group-list'));

    const none = render(group([false, false]), false);

    assert.ok(!none.includes('manual-badge'));
});

test('renderFlagAddedCard escapes the key and components', () => {
    const { run, ctx } = loadApp();

    inCtx(ctx, 'f', { key: EVIL, createdAt: ago(0), components: [EVIL, 'c2'] });
    const out = String(run('renderFlagAddedCard(f)'));

    assert.ok(!out.includes(EVIL));
    assert.ok(out.includes('c2'));
    inCtx(ctx, 'f', { key: 'k', createdAt: ago(0) });
    assert.ok(String(run('renderFlagAddedCard(f)')).includes('k'));
});

test('flagAddedEvents / flagChangeEvents / eventMatchesComponent', () => {
    const { ev, setState } = loadApp();

    setState({
        flagsMeta: { a: { createdAt: '2026-01-01', components: ['c'] }, b: {}, c: { createdAt: '2026-02-01' } },
        flagStateHistory: [{ key: 'a', env: 'prod', source: 'build', enabled: 1, changedAt: 't', changedBy: 'u', extra: 1 }],
    });
    assert.equal(ev('flagAddedEvents()').length, 2);
    assert.equal(ev('flagChangeEvents()').length, 1);
    setState({ flagsMeta: undefined, flagStateHistory: undefined });
    assert.deepEqual(ev('flagAddedEvents()'), []);
    assert.deepEqual(ev('flagChangeEvents()'), []);

    assert.equal(ev("eventMatchesComponent({ kind: 'deploy', data: { component: 'x' } }, '')"), true);
    assert.equal(ev("eventMatchesComponent({ kind: 'deploy', data: { component: 'x' } }, 'x')"), true);
    assert.equal(ev("eventMatchesComponent({ kind: 'deploy', data: { component: 'x' } }, 'y')"), false);
    assert.equal(ev("eventMatchesComponent({ kind: 'flag-added', data: { components: ['x'] } }, 'x')"), true);
    assert.equal(ev("eventMatchesComponent({ kind: 'flag-added', data: {} }, 'x')"), false);
});

test('attachFlagFlipsToDeploys attaches flips to nearby matching deploys', () => {
    const { ev, setState } = loadApp();

    setState({
        deployments: [
            dep({ id: 1, component: 'a', deployedAt: ago(0, 5) }), dep({ id: 2, component: 'a', deployedAt: ago(0, 2) }),
            dep({ id: 3, component: 'b', deployedAt: ago(0, 1) }), dep({ id: 4, component: 'a', environment: 'qa', deployedAt: ago(0, 1) }),
        ],
        flagsMeta: { scoped: { components: ['a'] }, anywhere: {} },
        flagStateHistory: [
            { key: 'scoped', env: 'prod', enabled: true, changedAt: ago(0) },
            { key: 'anywhere', env: 'prod', enabled: false, changedAt: ago(0) },
            { key: 'early', env: 'prod', enabled: true, changedAt: ago(0, 30) },
            { key: 'unknownmeta', env: 'qa', enabled: true, changedAt: ago(0) },
        ],
    });
    const out = ev('attachFlagFlipsToDeploys()');

    assert.ok(out && typeof out === 'object');
    assert.ok(Object.keys(out).length >= 2);
});

test('groupConsecutiveDeploys groups same service/version/env on one day and breaks on failures', () => {
    const { ev, ctx } = loadApp();
    const e = (id, o = {}) => ({ kind: 'deploy', at: o.deployedAt || ago(id), data: dep({ id, deployedAt: ago(id), ...o }) });

    inCtx(ctx, 'events', [
        e(1), e(2), e(3, { status: 'failure' }), e(4), e(5, { version: 'v2' }), e(6, { environment: 'qa' }), { kind: 'flag-added', at: ago(7), data: {} },
        e(8, { deployedAt: ago(0, 2) }), e(9, { deployedAt: ago(0, 2) }),
    ]);
    const out = ev('groupConsecutiveDeploys(events)');

    assert.ok(out.some(g => g.kind === 'deploy-group' && g.runs.length === 2));
    assert.ok(out.some(g => g.kind === 'deploy'));
    assert.ok(out.some(g => g.kind === 'flag-added'));
});

test('renderTimeline: empty state', () => {
    const { run, setState, html } = loadApp();

    setState({});
    run('renderTimeline()');
    assert.ok(html('timeline').includes('No activity to show'));
});

test('renderTimeline: day headers, flag-added cards, filters and range cutoff', () => {
    const { run, setState, html, el } = loadApp();

    setState({
        deployments: [
            dep({ id: 1, component: 'a', version: 'v1', deployedAt: ago(1) }), dep({ id: 2, component: 'b', environment: 'qa', version: 'v2', deployedAt: ago(2) }),
            dep({ id: 3, component: 'a', version: 'old', deployedAt: ago(0, 20) }),
        ],
        flagsMeta: { fresh: { createdAt: ago(3), components: ['a'] } },
        flagStateHistory: [{ key: 'fresh', env: 'prod', enabled: true, changedAt: ago(0) }],
    });
    run('renderTimeline()');
    let out = html('timeline');

    assert.ok(out.includes('deploy-item'));
    assert.ok(out.includes('v1') && out.includes('v2') && out.includes('old'));

    el('filterEnv').value = 'qa';
    run('renderTimeline()');
    out = html('timeline');
    assert.ok(out.includes('v2') && !out.includes('>v1<'));

    el('filterEnv').value = '';
    el('filterComponent').value = 'a';
    run('renderTimeline()');
    out = html('timeline');
    assert.ok(out.includes('v1') && !out.includes('>v2<'));

    el('filterComponent').value = '';
    el('filterDeployRange').value = '7';
    run('renderTimeline()');
    out = html('timeline');
    assert.ok(out.includes('v1') && !out.includes('>old<'));
});

test('renderTimeline: multi-run groups toggle open/closed via the button handler', () => {
    const { run, setState, html, el } = loadApp();
    const btn = new El('button');

    setState({ deployments: [
        dep({ id: 1, version: 'v1', deployedAt: ago(1) }), dep({ id: 2, version: 'v1', deployedAt: ago(5) }), dep({ id: 3, version: 'v0', deployedAt: ago(8) }),
    ] });
    el('timeline').qsa = sel => (sel === '.deploy-group-toggle' ? [btn] : []);
    run('renderTimeline()');
    const out = html('timeline');

    assert.ok(out.includes('2 deploys'));
    assert.ok(!out.includes('deploy-group-list'));

    btn.dataset.groupKey = out.match(/data-group-key="([^"]*)"/)[1];
    btn.onclick();
    assert.ok(html('timeline').includes('deploy-group-list'));
    btn.onclick();
    assert.ok(!html('timeline').includes('deploy-group-list'));
});

test('renderTimeline pagination: sentinel appears and resetDeployPagination restores the page size', () => {
    const { run, setState, html } = loadApp();

    setState({ deployments: [dep({ id: 1, version: 'a' }), dep({ id: 2, version: 'b', deployedAt: ago(5) }), dep({ id: 3, version: 'c', deployedAt: ago(10) })] });
    run('visibleDeployCount = 2; renderTimeline()');
    assert.ok(html('timeline').includes('deployLoadMore'));
    run('visibleDeployCount = 99; renderTimeline()');
    assert.ok(!html('timeline').includes('deployLoadMore'));
    run('visibleDeployCount = 1; resetDeployPagination()');
    assert.ok(run('visibleDeployCount') > 1);
});

test('flagBlastRadius lists unfinished keys only when work is mixed', () => {
    const { ev, setState } = loadApp();
    const cat = c => ({ statusCategory: c });

    setState({ issueStatusIndex: { 'A-1': cat('done'), 'A-2': cat('indeterminate'), 'A-3': cat('new') } });
    assert.deepEqual(ev("flagBlastRadius({ jiraKeys: ['A-1', 'A-2', 'A-3'] })"), ['A-2', 'A-3']);
    assert.equal(ev("flagBlastRadius({ jiraKeys: ['A-1'] })"), null);
    assert.equal(ev('flagBlastRadius({})'), null);
    assert.equal(ev("flagBlastRadius({ jiraKeys: ['A-2', 'A-3'] })"), null);
});

test('flagStaleWarning requires every linked issue Done and a long-ON flag', () => {
    const { ev, setState } = loadApp();
    const done = { statusCategory: 'done' };

    setState({
        issueStatusIndex: { 'A-1': done, 'A-2': done, 'A-3': { statusCategory: 'new' } },
        flagStates: {
            old: { prod: { build: flagEntry(true, ago(0, 100)) }, qa: { build: flagEntry(true, ago(0, 70)) } },
            recent: { prod: { build: flagEntry(true, ago(0, 10)) } },
            off: { prod: { build: flagEntry(false, ago(0, 100)) } },
        },
    });
    const w = ev("flagStaleWarning({ jiraKeys: ['A-1', 'A-2'] }, 'old')");

    assert.equal(w.env, 'prod');
    assert.equal(w.days, 100);
    assert.equal(ev("flagStaleWarning({ jiraKeys: ['A-1'] }, 'recent')"), null);
    assert.equal(ev("flagStaleWarning({ jiraKeys: ['A-1'] }, 'off')"), null);
    assert.equal(ev("flagStaleWarning({ jiraKeys: ['A-1'] }, 'nostate')"), null);
    assert.equal(ev("flagStaleWarning({ jiraKeys: ['A-1', 'A-3'] }, 'old')"), null);
    assert.equal(ev("flagStaleWarning({}, 'old')"), null);
});

test('renderFlags: empty states and source filter', () => {
    const { run, setState, html, el } = loadApp();

    setState({});
    run('renderFlags()');
    assert.ok(html('flags').includes('No flags defined'));

    setState({ flagsMeta: { k: { source: 'build' } } });
    el('filterFlagSource').value = 'runtime-be';
    run('renderFlags()');
    assert.ok(html('flags').includes('No flags match this filter'));
    el('filterFlagSource').value = 'build';
    run('renderFlags()');
    assert.ok(html('flags').includes("ff-row"));
});

test('renderFlags: full cards with blast radius, divergence, stale and escaping', () => {
    const { run, setState, html, el } = loadApp();

    setState({
        issueStatusIndex: { 'D-1': { statusCategory: 'done' }, 'D-2': { statusCategory: 'done' }, 'W-1': { statusCategory: 'new' } },
        flagsMeta: {
            [EVIL]: { source: 'runtime-be', description: EVIL, jiraKeys: ['D-1', 'D-2'], components: [EVIL], createdAt: ago(0, 3) },
            blast: { source: 'build', description: 'b', jiraKeys: ['D-1', 'W-1'] },
            bare: { source: 'build' },
        },
        flagStates: {
            [EVIL]: { prod: { build: flagEntry(true, ago(0, 90)), 'runtime-be': flagEntry(false, ago(0, 90)) } },
            blast: { test: { build: flagEntry(true) } },
        },
    });
    run('renderFlags()');
    const out = html('flags');

    assert.ok(!out.includes(EVIL));
    assert.equal(out.split('class="ff-row"').length - 1, 3);
    assert.ok(out.includes('W-1'));
    assert.ok(el('flagsDivergeNote').textContent.includes('diverge'));

    setState({
        issueStatusIndex: { 'D-1': { statusCategory: 'done' } },
        flagsMeta: { s: { source: 'build', jiraKeys: ['D-1'] }, t: {}, u: {} },
        flagStates: { s: { prod: { build: flagEntry(true, ago(0, 90)) } }, t: { qa: { build: flagEntry(false), 'runtime-be': flagEntry(true) } }, u: { qa: { build: flagEntry(true), 'runtime-be': flagEntry(false) } } },
    });
    run('renderFlags()');
    assert.ok(html('flags').includes('stale') || html('flags').includes('Stale'));
    assert.ok(el('flagsDivergeNote').textContent.startsWith('2'));
});

test('renderFlags: sticky-header columns, ON/OFF pills, details drawer and none-badges', () => {
    const { run, setState, html } = loadApp();

    setState({
        flagsMeta: {
            full: { source: 'build', description: 'does things', jiraKeys: ['D-1'], components: ['svc-a', 'svc-b'], createdAt: ago(0, 3) },
            bare: { source: 'runtime-be' },
        },
        flagStates: { full: { test: { build: flagEntry(true) }, qa: { build: flagEntry(false) } } },
    });
    run('openFlagDetails.clear()');
    run('renderFlags()');

    const out = html('flags');

    assert.ok(out.includes('class="ff-cols"'));
    assert.ok(['Flag', 'TEST', 'QA', 'PROD'].every(c => out.includes(`<span>${c}</span>`)));
    assert.ok(out.includes('Build-time (FE)') && out.includes('Runtime (BE)'));
    assert.ok(out.includes('flag-row-state flag-on-text'));
    assert.ok(out.includes('flag-row-state flag-off-text'));
    assert.ok(out.includes('flag-row-state flag-missing-text'));
    assert.ok(out.includes('does things') && out.includes('svc-a, svc-b'));
    assert.ok(out.includes('Not linked') && out.includes('Not used in any component'));
    assert.ok(out.includes('No description provided'));
    // closed by default
    assert.equal(out.split('aria-expanded="false"').length - 1, 2);
    assert.ok(!out.includes('aria-expanded="true"'));

    // an open drawer survives a re-render
    run("openFlagDetails.add('full')");
    run('renderFlags()');

    const reopened = html('flags');

    assert.equal(reopened.split('aria-expanded="true"').length - 1, 1);
    assert.equal(reopened.split('aria-expanded="false"').length - 1, 1);
});

test('openDriftModal: shows the file diff first and the raw history counts separately', () => {
    const { run, el } = loadApp();

    el('driftModal').showModal = () => {};
    run("openDriftModal({ env: 'TEST', behind: '2', skipped: '4', diff: JSON.stringify({ files: 2, paths: ['x', 'y'], ignored: 0 }) })");

    const out = String(el('driftModal').innerHTML);

    assert.ok(out.indexOf('2 files differ') < out.indexOf('Git history'));
    assert.ok(out.includes('2 commit(s) on TEST'));
    assert.ok(out.includes('4 commit(s) here'));
});
