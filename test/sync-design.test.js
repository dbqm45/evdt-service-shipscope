// Tests scripts/sync-design.js with --source (no network): the pinned copy of the suite's look in docs/design/.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FILES, MARKS, readPin, differences, run } = require('../scripts/sync-design');

const TMP = path.join(__dirname, '.tmp-sync-design');
const COPY = path.join(__dirname, '..', 'docs', 'design');

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function source(){
    const dir = path.join(TMP, 'source');
    fs.rmSync(dir, { recursive: true, force: true });
    for (const f of FILES) {
        fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        fs.copyFileSync(path.join(COPY, f), path.join(dir, f));
    }
    fs.mkdirSync(path.join(dir, 'components'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'components', 'not-copied.css'), '.dis-x {}');
    return dir;
}

const quiet = (fn) => {
    const log = console.log;
    console.log = () => {};
    try {
        return fn();
    } finally {
        console.log = log;
    }
};

test('the pin names a full commit of di-contract, and the copy holds exactly the files named', () => {
    const pin = readPin();
    assert.strictEqual(pin.repo, 'dbqm45/di-contract');
    assert.match(pin.commit, /^[0-9a-f]{40}$/);
    assert.ok(MARKS.includes('di-release'), 'this application\'s own mark');
    assert.deepStrictEqual(differences(COPY), [], 'docs/design/ is consistent with itself');
});

test('sync writes the named files only; check reports a changed, missing or extra file', () => {
    const src = source();
    const target = path.join(TMP, 'copy');
    assert.strictEqual(quiet(() => run('sync', src, 'test', target)), 0);
    assert.ok(!fs.existsSync(path.join(target, 'components')), 'only the files FILES names');
    assert.strictEqual(quiet(() => run('check', src, 'test', target)), 0);

    fs.appendFileSync(path.join(target, 'tokens.css'), '\n/* edited */');
    fs.rmSync(path.join(target, 'marks', 'di-admin.svg'));
    fs.writeFileSync(path.join(target, 'extra.css'), '');
    assert.deepStrictEqual(differences(src, target), ['missing: marks/di-admin.svg', 'differs: tokens.css', 'not in design/: extra.css']);
    assert.strictEqual(quiet(() => run('check', src, 'test', target)), 1);
    assert.strictEqual(quiet(() => run('sync', src, 'test', target)), 0);
    assert.deepStrictEqual(differences(src, target), []);
});

test('a source without the files: 2, nothing written', () => {
    const empty = path.join(TMP, 'empty');
    fs.mkdirSync(empty, { recursive: true });
    assert.strictEqual(quiet(() => run('check', empty, 'empty')), 2);
    const partial = source();
    fs.rmSync(path.join(partial, 'icons', 'grid.svg'));
    const target = path.join(TMP, 'partial-copy');
    assert.strictEqual(quiet(() => run('sync', partial, 'partial', target)), 2);
    assert.ok(!fs.existsSync(target));
});

test('readPin refuses anything but repo and a full sha', () => {
    const file = path.join(TMP, 'pin.json');
    fs.mkdirSync(TMP, { recursive: true });
    for (const bad of [{ repo: 'a/b' }, { repo: 'a/b', commit: 'abc' }, { repo: 'a b', commit: 'a'.repeat(40) }, { repo: 'a/b', commit: 'a'.repeat(40), extra: 1 }]) {
        fs.writeFileSync(file, JSON.stringify(bad));
        assert.throws(() => readPin(file));
    }
});
