#!/usr/bin/env node
// Deletes a suite organization's data in DI Release (dbqm45/pdi docs/plan-usuwanie-organizacji.md, step 2): the workspace
// linked to it with everything it holds, its Jira webhook, and the suite people of it who are in no other workspace.
// The suite's operator runs it in the worker's container (it alone can open sealed Jira tokens), after DI Identity's
// `org freeze` and before its `org delete`; lib/organization-removal.js says what goes.
//
//   node server/scripts/delete-organization.js <alias> --dry-run
//   node server/scripts/delete-organization.js <alias> --confirm <alias>
//
// It prints one JSON line of counts on stdout (no names, no data) and refuses the default organization
// (SUITE_ORGANIZATION). Exit codes: 0 done (also when nothing was left), 2 refused.
'use strict';

const { deleteOrganization, RemovalRefusedError } = require('../lib/organization-removal');

/**
 * @param {{ argv: string[], env: Record<string, string|undefined>, pool: import('pg').Pool, io: { out: (s: string) => void, err: (s: string) => void }, atlassian?: object|null, fetchImpl?: typeof fetch }} input
 * @returns {Promise<number>} the exit code
 */
async function run({ argv, env, pool, io, atlassian = null, fetchImpl }) {
    const usage = 'usage: delete-organization.js <alias> --dry-run | --confirm <alias>';
    const [alias, ...rest] = argv;
    const dryRun = rest.length === 1 && rest[0] === '--dry-run';
    const confirm = rest.length === 2 && rest[0] === '--confirm' ? rest[1] : undefined;
    if (!alias || alias.startsWith('--') || (!dryRun && !confirm)) {
        io.err(`✗ ${usage}\n`);
        return 2;
    }
    try {
        const result = await deleteOrganization(pool, {
            alias, dryRun, confirm, defaultOrganization: (env.SUITE_ORGANIZATION || '').trim(), atlassian, ...(fetchImpl ? { fetch: fetchImpl } : {}),
        });
        io.out(`${JSON.stringify(result)}\n`);
        if (!dryRun && !result.workspaces && !result.people) io.err(`✓ nothing of ${alias} was left in DI Release\n`);
        return 0;
    } catch (err) {
        if (err instanceof RemovalRefusedError) {
            io.err(`✗ ${err.message}\n`);
            return 2;
        }
        throw err;
    }
}

if (require.main === module) {
    const { createPool } = require('../lib/db');
    const { loadAtlassianConfig, loadSealingKeys } = require('../lib/config');
    const pool = createPool();
    const atlassian = loadAtlassianConfig(process.env);
    if (atlassian) atlassian.sealingKeys = loadSealingKeys(process.env, { withPrivate: true });
    run({ argv: process.argv.slice(2), env: process.env, pool, atlassian, io: { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) } })
        .then((code) => { process.exitCode = code; })
        .catch((err) => { process.stderr.write(`✗ ${err.message}\n`); process.exitCode = 1; })
        .finally(() => pool.end());
}

module.exports = { run };
