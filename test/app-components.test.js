// Tests docs/app-components.js (vm, no DOM needed: components are pure string builders over app-html.js + ICONS).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const stubElement = () => ({ setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, classList: { toggle() {}, add() {} }, style: {} });

function load(){
    const ctx = { console, URLSearchParams, location: { search: '' }, localStorage: { setItem() {}, getItem: () => null },
        document: { documentElement: stubElement(), getElementById: () => stubElement() } };

    vm.createContext(ctx);
    ['app-html', 'app-icons', 'app-core', 'app-components'].forEach(f =>
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', `${f}.js`), 'utf8'), ctx));

    return code => String(vm.runInContext(code, ctx));
}

const run = load();

test('classNames drops falsy parts', () => {
    assert.equal(run(`classNames('a', '', null, 'b', false)`), 'a b');
});

test('Environments (S3a): the env card head, a service row with its state pill, and the drift panel', () => {
    const head = run(`EnvCardHeader({ env: 'prod', lastDeploy: 'last deploy 2 hr ago', serviceCount: 1 })`);
    assert.match(head, /class="env-chip env-chip-prod" aria-hidden="true">PROD</);
    assert.match(head, /class="env-name">PROD</);
    assert.match(head, /1 service</);
    assert.match(run(`EnvCardHeader({ env: 'test', lastDeploy: 'x', serviceCount: 2 })`), /class="env-name">test<.*2 services/s);

    // Never a colour alone (the suite's rule 3): the state's icon, then its word.
    assert.equal(run(`StagePill({ label: 'Hidden', tone: 'neutral', title: 'T' })`), `<span class="dis-pill dis-pill--neutral" title="T">${run('STATE_ICONS.neutral')}Hidden</span>`);
    const row = run(`ServiceRowContent({ name: '<b>', description: 'd', version: 'v1', note: 'was v2', pill: StagePill({ label: 'Rolled back', tone: 'problem' }) })`);
    assert.match(row, /title="d"><span class="comp-name-text">&lt;b&gt;</);
    assert.match(row, /class="comp-version">v1 · was v2</);
    assert.match(row, /dis-pill--problem/);
    assert.match(run(`ServiceRowContent({ name: 'a', version: '', note: 'not deployed', pill: '' })`), /class="comp-version">not deployed</);

    const panel = run(`DriftPanel({ count: 1, empty: 'none', items: [DriftItem({ kind: 'flag', title: '<t>', detail: 'd', tag: 'FE on, BE off', action: OpenFlagButton({ flag: 'k' }) })] })`);
    assert.match(panel, /Drift between stages<\/span><span class="drift-count">1</);
    assert.match(panel, /dis-attn__icon--problem/);
    assert.match(panel, /&lt;t&gt;/);
    assert.match(panel, /data-open-flag="k">Open flag</);
    assert.ok(!panel.includes('data-drift-all'), 'no "Show all stages" without a narrowed scope');
    const narrowed = run(`DriftPanel({ count: 0, scope: 'QA → PROD', empty: 'nothing here', items: [] })`);
    assert.match(narrowed, /drift-scope">QA → PROD</);
    assert.match(narrowed, /data-drift-all>Show all stages</);
    assert.match(narrowed, /<p class="drift-empty">nothing here<\/p>/);
});

test('RecentDeploysTable lists rows with a state pill and links to the history; empty without rows', () => {
    const table = run(`RecentDeploysTable({ rows: [{ title: 'svc v1', sub: 'by a · 1 hr ago', env: 'PROD', items: 'A-1', status: { label: 'Succeeded', tone: 'ok' }, duration: '4m 0s' }] })`);
    assert.match(table, /href="#history">All deployments ›</);
    assert.match(table, /<th scope="col">Deployment<\/th>/);
    assert.match(table, /recent-title">svc v1</);
    assert.match(table, /dis-pill dis-pill--ok/);
    assert.match(table, /class="num">4m 0s</);
    assert.match(run(`RecentDeploysTable({ rows: [] })`), /No deployments yet\./);
});

test('Tag: plain, titled and icon variants', () => {
    assert.equal(run(`Tag({ text: 'x', cls: 'mono' })`), '<span class="tag mono">x</span>');
    assert.equal(run(`Tag({ text: 'x', title: 'T' })`), '<span class="tag" title="T">x</span>');
    assert.match(run(`Tag({ text: 'x', cls: 'c', icon: ICONS.flag })`), /^<span class="tag tag-flagged c"><svg/);
});

test('StatusPill: the state\'s icon and word, plain, or outlined in red with a warning icon for "FE on, BE off"; IssueBreakdown lists the warnings', () => {
    // Never a colour alone (the suite's rule 3): each state's icon, then its word.
    assert.equal(run(`StatusPill({ cls: 'st-released', label: 'Released', title: 'T' })`), `<span class="status-pill st-released" title="T">${run('STATE_ICONS.ok')}Released</span>`);
    for (const [cls, state] of [['st-deployed', 'progress'], ['st-partial', 'waiting'], ['st-dependency', 'problem'], ['st-none', 'neutral'], ['st-unknown', 'neutral']]) {
        assert.ok(run(`StatusPill({ cls: '${cls}', label: 'L', title: '' })`).includes(`${run(`STATE_ICONS.${state}`)}L`), cls);
    }
    assert.match(run(`StatusPill({ cls: 'st-partial', label: 'Partial', title: '<x>', alert: true })`), /^<span class="status-pill st-partial status-pill-alert" title="&lt;x&gt;"><svg[^>]*>.*<\/svg>Partial<svg/);
    const breakdown = run(`IssueBreakdown({ issueKey: 'K-1', rows: [], noFlagReason: 'r', mismatch: ['PROD: <web> has it on, but api has its flag off'] })`);
    assert.match(breakdown, /breakdown-row breakdown-alert.*Frontend on, backend off.*PROD: &lt;web&gt; has it on, but api has its flag off/s);
    assert.doesNotMatch(run(`IssueBreakdown({ issueKey: 'K-1', rows: [], noFlagReason: 'r' })`), /breakdown-alert/);
});

test('SkippedEnvBadge names the stage that was skipped', () => {
    const out = run(`SkippedEnvBadge({ env: 'qa' })`);
    assert.match(out, /class="skipped-env-badge"/);
    assert.match(out, /skipped QA/);
    assert.match(out, /title="[^"]*never had a successful deploy on QA/);
});

test('EmptyState adds the panel class on request', () => {
    assert.equal(run(`EmptyState({ message: 'm' })`), '<div class="empty">m</div>');
    assert.equal(run(`EmptyState({ message: 'm', panel: true })`), '<div class="empty panel">m</div>');
});

test('ItemCount pluralizes', () => {
    assert.match(run(`ItemCount({ count: 1 })`), /<\/span> item$/);
    assert.match(run(`ItemCount({ count: 2 })`), /<\/span> items$/);
});

test('joinMeta drops falsy parts and separates the rest', () => {
    assert.equal(run(`joinMeta(['a', null, 'b'])`), 'a<span class="deploy-meta-dot"></span>b');
});

test('ExternalLink escapes the href and can stop click propagation, without an inline handler', () => {
    const out = run(`ExternalLink({ href: 'https://example.com/a"b', stopClick: true, children: 'go' })`);

    assert.match(out, /href="https:\/\/example\.com\/a&quot;b"/);
    assert.match(out, / data-stop-click/);
    assert.doesNotMatch(out, /onclick/);
    assert.doesNotMatch(run(`ExternalLink({ href: 'https://example.com/', children: 'go' })`), /data-stop-click/);
});

test('ExternalLink links only https URLs without user info; anything else is plain text', () => {
    for (const href of ['https://github.com/acme/web/actions/runs/1', 'https://acme.atlassian.net/browse/ABC-1?x=1#y', 'https://ghe.example:8443/a']) {
        assert.match(run(`ExternalLink({ href: ${JSON.stringify(href)}, children: 'go' })`), /^<a /, href);
    }
    for (const href of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'http://example.com/',
        '//evil.example/', '/relative', '#', 'https://github.com@evil.example/login', 'https://user:pw@evil.example/', 'https://', 'https:\\\\evil.example']) {
        assert.equal(run(`ExternalLink({ href: ${JSON.stringify(href)}, children: 'go' })`), '<span>go</span>', href);
    }
});

test('the drift modal closes through data-close-dialog; no component uses an inline handler', () => {
    assert.match(run(`DriftModalContent({ headTitle: 'Diff', sections: [] })`), /<button[^>]*class="drift-modal-close"[^>]*data-close-dialog>/);
    const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'app-components.js'), 'utf8');
    assert.doesNotMatch(source, /\son[a-z]+="/, 'no inline event handler attributes in the markup');
});

test('ExternalLink without an href is the same text, unlinked', () => {
    assert.equal(run(`ExternalLink({ href: null, cls: 'issue-badge', stopClick: true, children: 'ABC-1' })`), '<span class="issue-badge">ABC-1</span>');
    assert.equal(run(`IssueBadge({ issueKey: '<x>', href: '' })`), '<span class="issue-badge">&lt;x&gt;</span>');
});

test('EpicProgress renders nothing but a placeholder without a rollup', () => {
    assert.equal(run(`EpicProgress({ progress: null })`), '<div class="wi-epic-progress"></div>');
    assert.match(run(`EpicProgress({ progress: { released: 1, code: 0, total: 2 } })`), /wi-epic-partial/);
});

test('BarRow and BarSegment', () => {
    const seg = run(`BarSegment({ cls: 'seg-x', widthPct: 33.333, title: 't' })`);

    assert.match(seg, /data-w="33.3"/);
    assert.doesNotMatch(seg, /style=/);
    assert.match(run(`BarRow({ label: 'L', valueText: 5, segments: BarSegment({ cls: 'c', widthPct: 10, title: 't' }) })`), /bar-row-count">5</);
});

test('FlagStateText maps kind to label and class', () => {
    assert.match(run(`FlagStateText({ kind: 'on' })`), /flag-on-text">ON</);
    assert.match(run(`FlagStateText({ kind: 'off', cls: 'ff-state', title: 'x' })`), /flag-off-text ff-state" title="x">OFF</);
    assert.match(run(`FlagStateText({ kind: 'missing' })`), /flag-missing-text">—</);
});

test('DeployChips returns nothing without issues or flags', () => {
    assert.equal(run(`DeployChips({ issues: [], flagBadges: {} })`), '');
    assert.match(run(`DeployChips({ issues: [{ key: 'A-1', href: '/A-1' }], flagBadges: { f: true } })`), /issue-badge.*rf-on/s);
});

test('STATE_ICONS draws the suite\'s five state icons exactly as the pinned copy has them (docs/design/icons/)', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    for (const state of ['ok', 'progress', 'waiting', 'problem', 'neutral']) {
        const file = fs.readFileSync(path.join(__dirname, '..', 'docs', 'design', 'icons', `${state}.svg`), 'utf8');
        const shapes = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(file)[1].trim();
        const drawn = String(run(`STATE_ICONS.${state}`));
        assert.ok(drawn.includes(`>${shapes}</svg>`), state);
        assert.match(drawn, /stroke="currentColor"/, `${state} takes the pill's colour`);
        assert.match(drawn, /aria-hidden="true"/, `${state}: the word says it`);
    }
});
