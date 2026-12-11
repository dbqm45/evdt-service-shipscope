#!/usr/bin/env node
// docs/design/: a pinned copy of the suite's look (dbqm45/di-contract design/), never edited here.
//
// It gives ShipScope the suite's look (S1 of the redesign): docs/style.css imports design/tokens.css and declares the
// Inter files of design/fonts/ (the server serves them at /ui/design/ and /t/<tenantId>/design/, a file:// preview
// reads them from disk). S2 adds components.css (the shared dis-* classes of the shell, imported by every page), the
// state icons (copied into docs/app-icons.js STATE_ICONS), the menu icon and the app's mark; the app switcher
// (contract 0.38.0) uses the marks and the grid icon (server/lib/dashboard-assets.js).
// design/ has no version of its own, so the pin (scripts/design-pin.json) names a commit of di-contract's main.
//
//   node scripts/sync-design.js sync  [--source DIR]   # copy FILES from design/ of the pinned commit
//   node scripts/sync-design.js check [--source DIR]   # compare; exit 1 with the differences
//
// --source DIR: a local design/ directory instead of fetching the commit (tests, offline work). Updating: change
// "commit" in the pin, run sync, run the tests, open a PR. A file in the copy that FILES does not name is a difference
// too, and sync removes it. Exit code: 0 — consistent or written, 1 — differs, 2 — bad pin or the commit could not be
// fetched. Node and git only.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PIN = path.join(__dirname, 'design-pin.json');
const TARGET = path.join(ROOT, 'docs', 'design');
// The marks of the suite's applications: the file name is the client id in the suite's identity service.
const MARKS = ['di-admin', 'di-channels', 'di-decision', 'di-definition', 'di-quality', 'di-release', 'di-release-control', 'sprintdeck'];
// Inter, served by ShipScope itself (no font host): the two woff2 files and their licence.
// The five states of a pill (docs/app-icons.js STATE_ICONS draws them inline, file:// cannot fetch an icon to colour),
// the phone menu button and the app switcher's grid.
const ICONS = ['ok', 'progress', 'waiting', 'problem', 'neutral', 'menu', 'grid'];
const FONTS = ['fonts/inter-latin.woff2', 'fonts/inter-latin-ext.woff2', 'fonts/OFL.txt'];
const FILES = ['tokens.css', 'components.css', ...MARKS.map((m) => `marks/${m}.svg`), ...ICONS.map((i) => `icons/${i}.svg`), ...FONTS];

/** @param {string} [file] @returns {{ repo: string, commit: string }} */
function readPin(file = PIN) {
    const pin = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!pin || typeof pin !== 'object' || Object.keys(pin).sort().join() !== 'commit,repo') throw new Error('the pin has exactly two keys: repo and commit');
    if (!/^[\w.-]+\/[\w.-]+$/.test(String(pin.repo))) throw new Error('repo is owner/name');
    if (!/^[0-9a-f]{40}$/.test(String(pin.commit))) throw new Error('commit is a full 40-character sha');
    return { repo: String(pin.repo), commit: String(pin.commit) };
}

/** @param {string} root @returns {string[]} relative paths of every file under root */
function filesIn(root) {
    if (!fs.existsSync(root)) return [];
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push(path.relative(root, full).split(path.sep).join('/'));
        }
    };
    walk(root);
    return out.sort();
}

/** @param {string} source @param {string} [target] @returns {string[]} the differences, empty when consistent */
function differences(source, target = TARGET) {
    const have = new Set(filesIn(target));
    const out = FILES.filter((f) => !fs.existsSync(path.join(source, f))).map((f) => `not pinned: design/${f}`);
    const wanted = FILES.filter((f) => fs.existsSync(path.join(source, f)));
    out.push(...wanted.filter((f) => !have.has(f)).map((f) => `missing: ${f}`));
    out.push(...wanted.filter((f) => have.has(f) && !fs.readFileSync(path.join(source, f)).equals(fs.readFileSync(path.join(target, f)))).map((f) => `differs: ${f}`));
    out.push(...[...have].filter((f) => !FILES.includes(f)).map((f) => `not in design/: ${f}`));
    return out;
}

/** @param {'sync'|'check'} cmd @param {string} source @param {string} label @param {string} [target] @returns {number} */
function run(cmd, source, label, target = TARGET) {
    if (!fs.existsSync(path.join(source, 'tokens.css'))) {
        console.log(`✗ ${label}: no tokens.css there`);
        return 2;
    }
    if (cmd === 'sync') {
        const absent = FILES.filter((f) => !fs.existsSync(path.join(source, f)));
        if (absent.length) {
            console.log(`✗ ${label} does not have: ${absent.join(', ')}`);
            return 2;
        }
        fs.rmSync(target, { recursive: true, force: true });
        for (const f of FILES) {
            fs.mkdirSync(path.dirname(path.join(target, f)), { recursive: true });
            fs.copyFileSync(path.join(source, f), path.join(target, f));
        }
        console.log(`✓ docs/design/ written from ${label}`);
        return 0;
    }
    const diff = differences(source, target);
    if (diff.length) {
        console.log(`✗ docs/design/ differs from ${label}:`);
        for (const d of diff) console.log(`  ${d}`);
        return 1;
    }
    console.log(`✓ docs/design/ matches ${label}`);
    return 0;
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
    const cmd = argv[0];
    if (cmd !== 'sync' && cmd !== 'check') {
        console.log('usage: node scripts/sync-design.js sync|check [--source DIR]');
        return 2;
    }
    const at = argv.indexOf('--source');
    if (at !== -1) return run(cmd, path.resolve(argv[at + 1] || ''), argv[at + 1] || '');
    let pin;
    try {
        pin = readPin();
    } catch (err) {
        console.log(`✗ scripts/design-pin.json: ${err.message}`);
        return 2;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'design-'));
    try {
        const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'ignore', 'pipe'] });
        git('init', '-q', tmp);
        git('-C', tmp, 'fetch', '-q', '--depth', '1', `https://github.com/${pin.repo}.git`, pin.commit);
        git('-C', tmp, 'checkout', '-q', 'FETCH_HEAD');
    } catch (err) {
        console.log(`✗ could not fetch ${pin.repo}@${pin.commit.slice(0, 12)}: ${String(err.stderr || err.message).trim()}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        return 2;
    }
    try {
        return run(cmd, path.join(tmp, 'design'), `commit ${pin.commit.slice(0, 12)} of ${pin.repo}`);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { FILES, MARKS, readPin, differences, run };
