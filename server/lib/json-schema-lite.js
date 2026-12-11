// A JSON Schema check for the pinned copies of the suite contract's schemas (dbqm45/di-contract, formerly in pdi) (schemas/release-plan.v0.34.0.schema.json, and
// the envelope and payload definitions of schemas/event.v0.34.0.schema.json, lib/release-events-model.js checkEvent(), and schemas/connections-summary.v0.34.0.schema.json, test/suite-connections.test.js, and schemas/service-catalog.v0.34.0.schema.json, lib/service-catalog-model.js, and schemas/applications.v0.38.0.schema.json, lib/suite-apps.js),
// without a new dependency: exactly the keywords those copies use, enforced. KNOWN_KEYWORDS is the list;
// test/release-plans.test.js, test/suite-connections.test.js and test/service-catalog.test.js walk the pinned schemas and fail on any keyword not in it, so a newer schema copied in
// with a keyword this does not enforce stops the tests instead of letting a bad file through.

// Annotations ($schema, $id, title, description, default, format: the date fields also carry a pattern) are not checks.
// $defs holds definitions; $ref points at one of them (`#/$defs/<name>`, the only form the contract uses).
const KNOWN_KEYWORDS = ['$schema', '$id', 'title', 'description', 'default', 'format', '$defs', '$ref', 'type', 'required', 'properties', 'additionalProperties', 'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'pattern', 'enum'];

const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v);
const TYPE_WORDS = { object: 'an object', array: 'a list', string: 'text', integer: 'a whole number', number: 'a number', boolean: 'true or false', null: 'empty' };

/**
 * Every place `value` breaks `schema`, as "path: why" lines (`releases[0].id: does not match ^R[0-9]+$`); empty when
 * it is valid. Messages name paths and rules, never a value (an unknown key is a name the file chose, so it is shown).
 *
 * @param {object} schema
 * @param {unknown} value
 * @returns {string[]}
 */
function validate(schema, value) {
    const errors = [];
    const defs = schema.$defs || {};
    const check = (s, v, at) => {
        const where = at || '(root)';
        if (s.$ref !== undefined) {
            const name = /^#\/\$defs\/([^/]+)$/.exec(s.$ref);
            const target = name && Object.prototype.hasOwnProperty.call(defs, name[1]) ? defs[name[1]] : null;
            // A reference this cannot follow fails closed: nothing behind it would be checked otherwise.
            if (!target) errors.push(`${where}: the schema refers to ${s.$ref}, which is not defined`);
            else check(target, v, at);
            return;
        }
        if (s.type) {
            // One type, or a list of them (`["string", "null"]`, applications.v0.38.0): any of them will do.
            const actual = typeOf(v);
            const types = Array.isArray(s.type) ? s.type : [s.type];
            const ok = types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
            if (!ok) {
                errors.push(`${where}: is not ${types.map((t) => TYPE_WORDS[t] || t).join(' or ')}`);
                return;
            }
        }
        if (typeof v === 'string') {
            if (s.minLength !== undefined && v.length < s.minLength) errors.push(`${where}: shorter than ${s.minLength}`);
            if (s.maxLength !== undefined && [...v].length > s.maxLength) errors.push(`${where}: longer than ${s.maxLength}`);
            if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) errors.push(`${where}: does not match ${s.pattern}`);
        }
        if (s.enum !== undefined && !s.enum.includes(v)) errors.push(`${where}: is not one of ${s.enum.join(', ')}`);
        if (typeof v === 'number' && s.minimum !== undefined && v < s.minimum) errors.push(`${where}: below ${s.minimum}`);
        if (typeof v === 'number' && s.maximum !== undefined && v > s.maximum) errors.push(`${where}: above ${s.maximum}`);
        if (Array.isArray(v)) {
            if (s.minItems !== undefined && v.length < s.minItems) errors.push(`${where}: at least ${s.minItems} item${s.minItems === 1 ? '' : 's'}`);
            if (s.maxItems !== undefined && v.length > s.maxItems) errors.push(`${where}: at most ${s.maxItems} item${s.maxItems === 1 ? '' : 's'}`);
            // Only lists of scalars use it in the contract (`depends_on`); objects compare by their JSON.
            if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) errors.push(`${where}: has the same item more than once`);
            if (s.items) v.forEach((item, i) => check(s.items, item, `${at}[${i}]`));
        }
        if (typeOf(v) === 'object') {
            const props = s.properties || {};
            for (const key of s.required || []) if (!Object.prototype.hasOwnProperty.call(v, key)) errors.push(`${at ? `${at}.` : ''}${key}: is required`);
            for (const [key, child] of Object.entries(v)) {
                const path = at ? `${at}.${key}` : key;
                if (Object.prototype.hasOwnProperty.call(props, key)) check(props[key], child, path);
                else if (s.additionalProperties === false) errors.push(`${path}: is not allowed`);
            }
        }
    };
    check(schema, value, '');
    return errors;
}

module.exports = { KNOWN_KEYWORDS, validate };
