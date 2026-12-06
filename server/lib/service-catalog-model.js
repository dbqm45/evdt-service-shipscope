// The organization's service catalog (AN4, suite contract 0.33.0), pure rules: checking a file against the pinned
// schema and the reference rules the schema cannot express (the same as di-contract's `catalog_reference_problems`
// and pdi's `pdi.service_catalog`), and what the catalog says about one tracked repo. I/O is lib/service-catalog.js.
//
// ShipScope's components are tracked repos; a catalog service names the repos its code lives in (`repos[].repo`,
// GitHub's `owner/name`, case ignored like GitHub does; `path` narrows a repo to a folder, which ShipScope cannot see
// in a deployment, so every service of a repo counts for it). A repo's kind for the "FE on, BE off" warning is the
// one frontend/backend kind among its services; services of both kinds leave it unsaid rather than guessed.
const { validate } = require('./json-schema-lite');

const CATALOG_FILE = 'service-catalog.yaml';
const NOTE = 'The owner comes from the service catalog (AN4): information, not a permission.';

/** A catalog file that does not hold to the contract; the message names paths and rules, never a person. */
class ServiceCatalogError extends Error {}

/**
 * The reference rules outside the schema: unique names, `depends_on` only to services of the catalog and never to
 * the service itself.
 *
 * @param {{ services?: Array<{ name?: string, depends_on?: string[] }> }} catalog
 * @returns {string[]}
 */
function referenceProblems(catalog) {
    const services = (catalog.services || []).filter((s) => s && typeof s === 'object');
    const names = services.map((s) => s.name);
    const out = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].sort().map((n) => `services: "${n}" is listed more than once`);
    const known = new Set(names);
    for (const s of services) {
        for (const dep of s.depends_on || []) {
            if (dep === s.name) out.push(`services: "${dep}" depends on itself`);
            else if (!known.has(dep)) out.push(`services: "${s.name}" depends on "${dep}", which is not in the catalog`);
        }
    }
    return out;
}

/**
 * A parsed catalog file checked against the contract and, when the workspace is linked to an organization of the
 * suite, against that organization.
 *
 * @param {unknown} doc the file's parsed content
 * @param {{ schema: object, organization?: string|null }} input
 * @returns {{ organization: string, updated_at: string, services: object[] }}
 * @throws {ServiceCatalogError}
 */
function checkCatalog(doc, { schema, organization = null }) {
    const errors = validate(schema, doc);
    if (errors.length) throw new ServiceCatalogError(errors.slice(0, 10).join('; '));
    const refs = referenceProblems(doc);
    if (refs.length) throw new ServiceCatalogError(refs.slice(0, 10).join('; '));
    if (organization && doc.organization !== organization) {
        throw new ServiceCatalogError(`organization: the catalog is for "${doc.organization}", this workspace is linked to "${organization}"`);
    }
    return doc;
}

const personOf = (p) => (p ? { name: p.name } : null);

/**
 * The catalog's services whose code is in `fullName`, in catalog order, as Settings and the dashboard show them:
 * names only (never a suite id).
 *
 * @param {{ services: object[] }|null} catalog
 * @param {string} fullName `owner/name`
 * @returns {Array<{ service: string, title: string|null, kind: string|null, status: string, owner: { name: string }, deputy: { name: string }|null, team: string|null }>}
 */
function servicesOfRepo(catalog, fullName) {
    if (!catalog) return [];
    const wanted = String(fullName).toLowerCase();
    return catalog.services
        .filter((s) => (s.repos || []).some((r) => String(r.repo).toLowerCase() === wanted))
        .map((s) => ({
            service: s.name, title: s.title || null, kind: s.kind || null, status: s.status || 'active',
            owner: personOf(s.owner), deputy: personOf(s.deputy), team: s.team || null,
        }));
}

/**
 * The repo's role for the "FE on, BE off" warning: from the catalog when it names the repo (the one frontend/backend
 * kind among its services, else none, with the reason), else the admin's `tracked_repos.service_role`.
 *
 * @param {Array<{ kind: string|null }>} services servicesOfRepo()
 * @param {'frontend'|'backend'|null} manualRole
 * @returns {{ role: 'frontend'|'backend'|null, from: 'catalog'|'manual', reason?: 'mixed'|'other' }}
 */
function repoRole(services, manualRole) {
    if (!services.length) return { role: manualRole || null, from: 'manual' };
    const kinds = [...new Set(services.map((s) => s.kind).filter((k) => k === 'frontend' || k === 'backend'))];
    if (kinds.length === 1) return { role: kinds[0], from: 'catalog' };
    return { role: null, from: 'catalog', reason: kinds.length ? 'mixed' : 'other' };
}

/** One service as text: `charging-app (frontend): Anna, deputy Marek`, `[deprecated]` when it is. */
function serviceLine(s) {
    const kind = s.kind ? ` (${s.kind})` : '';
    const status = s.status === 'deprecated' ? ' [deprecated]' : '';
    const deputy = s.deputy ? `, deputy ${s.deputy.name}` : '';
    return `${s.service}${kind}${status}: ${s.owner ? s.owner.name : '?'}${deputy}`;
}

module.exports = { CATALOG_FILE, NOTE, ServiceCatalogError, referenceProblems, checkCatalog, servicesOfRepo, repoRole, serviceLine };
