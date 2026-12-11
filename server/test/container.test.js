const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The Dockerfile and compose.yaml are the deployment outside Render; like render-blueprint.test.js these checks read
// them as text and compare them with what the code and render.yaml need.
const REPO = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
const dockerfile = read('Dockerfile');
const compose = read('compose.yaml');
const blueprint = read('render.yaml');

/** One service's block of compose.yaml, by name. */
function service(name) {
    const match = new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n)+)`, 'm').exec(compose);
    assert.ok(match, `compose.yaml has the ${name} service`);
    return match[1];
}

/** The `KEY=` names an env example file sets. */
const exampleKeys = (file) => [...read(file).matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);

test('the image holds every path render.yaml deploys, and runs as an unprivileged user', () => {
    const copied = [...dockerfile.matchAll(/^COPY (.+) \S+$/gm)].flatMap((m) => m[1].split(/\s+/));
    const renderPaths = [...blueprint.matchAll(/^ {8}- (\S+)$/gm)].map((m) => m[1]);
    for (const p of new Set(renderPaths)) {
        // A whole directory (`server/**`, `docs/design/**`) is copied as the directory.
        const wanted = p.replace(/\/\*\*$/, '');
        // docs/app-*.js (the worker's filter) is inside docs/*.js.
        const covered = copied.includes(wanted) || copied.includes(wanted.replace(/\/[^/]*\*([^/]*)$/, '/*$1'));
        assert.ok(covered, `the Dockerfile copies ${wanted} (render.yaml deploys it)`);
    }
    assert.match(dockerfile, /npm ci --prefix server --omit=dev/);
    assert.match(dockerfile, /^USER node$/m);
    assert.match(dockerfile, /^CMD \["node", "server\/web\.js"\]$/m);
    for (const file of ['server/web.js', 'server/worker.js', 'server/scripts/migrate.js']) assert.ok(fs.existsSync(path.join(REPO, file)), file);
});

test('the build context leaves secrets and tests out', () => {
    const ignored = read('.dockerignore');
    for (const pattern of ['**/.env', '**/.env.*', '**/*.pem', '**/node_modules', '.git', 'server/test']) {
        assert.match(ignored, new RegExp(`^${pattern.replace(/[.*]/g, (c) => `\\${c}`)}$`, 'm'), pattern);
    }
});

test('compose: migrations run once before web and worker, as render.yaml\'s preDeployCommand', () => {
    assert.match(service('migrate'), /command: \["node", "server\/scripts\/migrate\.js"\]/);
    assert.match(service('migrate'), /restart: "no"/);
    for (const name of ['web', 'worker']) assert.match(service(name), /migrate:\n\s+condition: service_completed_successfully/, name);
    assert.match(service('worker'), /command: \["node", "server\/worker\.js"\]/);
    assert.doesNotMatch(service('web'), /command:/, 'the web service runs the image default, server/web.js');
    assert.match(service('web'), /"127\.0\.0\.1:\$\{SHIPSCOPE_PORT:-3000\}:3000"/, 'the web port only on the machine itself');
});

test('compose: the app connects as its own non-superuser role, so Row-Level Security applies', () => {
    assert.match(compose, /DATABASE_URL: postgres:\/\/shipscope_app:\$\{SHIPSCOPE_DB_PASSWORD\}@db:5432\/shipscope/);
    const init = read('deploy/postgres-init.sql');
    assert.match(init, /CREATE ROLE shipscope_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'app_password';/);
    assert.match(init, /CREATE DATABASE shipscope OWNER shipscope_app;/);
    assert.match(init, /\\getenv app_password SHIPSCOPE_DB_PASSWORD/);
    assert.match(service('db'), /postgres-init\.sql:\/docker-entrypoint-initdb\.d\//);
});

test('compose: only the worker can read the private sealing key', () => {
    assert.match(service('worker'), /path: \.env\.worker/);
    for (const name of ['web', 'migrate', 'db']) assert.doesNotMatch(service(name), /\.env\.worker/, name);
    assert.doesNotMatch(service('migrate'), /env_file/, 'migrations need only the database');
    const shared = exampleKeys('deploy/compose.env.example');
    assert.deepStrictEqual(exampleKeys('deploy/compose.worker.env.example'), ['SECRETS_PRIVATE_KEY', 'SECRETS_PRIVATE_KEY_PREVIOUS']);
    for (const key of ['SECRETS_PRIVATE_KEY', 'SECRETS_PRIVATE_KEY_PREVIOUS']) assert.ok(!shared.includes(key), `${key} is not in the shared .env`);
});

test('compose: the shared example names every variable render.yaml gives either service', () => {
    const shared = new Set(exampleKeys('deploy/compose.env.example'));
    const renderKeys = new Set([...blueprint.matchAll(/^ {6}- key: (\S+)/gm)].map((m) => m[1]));
    for (const key of renderKeys) {
        if (['NODE_VERSION', 'DATABASE_URL', 'SECRETS_PRIVATE_KEY', 'SECRETS_PRIVATE_KEY_PREVIOUS'].includes(key)) continue;
        assert.ok(shared.has(key), `deploy/compose.env.example sets ${key}`);
    }
    for (const value of read('deploy/compose.env.example').matchAll(/^(?:[A-Z_]*(?:SECRET|KEY|PASSWORD|TOKEN)[A-Z_]*)=(.+)$/gm)) {
        assert.fail(`no secret value in the example: ${value[0].split('=')[0]}`);
    }
});
