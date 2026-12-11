const fs = require('fs');
const path = require('path');

/**
 * The dashboard's static files (docs/), served by the Web Service at /t/<tenantId>/. Only an allowlist is
 * read -- the page, its stylesheet, icon and app-*.js scripts -- and kept in memory, so nothing else under
 * docs/ (documentation, GLOSSARY.md) is ever reachable through the server, and no request path is ever joined
 * onto the filesystem.
 */
const ASSET_PATTERN = /^(index\.html|style\.css|favicon\.svg|app-[a-z-]+\.js)$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.js': 'text/javascript; charset=utf-8' };

/**
 * @param {string} dir the docs/ directory
 * @returns {Map<string, { body: string, type: string }>} file name -> contents; empty if dir doesn't exist
 */
function loadDashboardAssets(dir) {
    const assets = new Map();
    if (!fs.existsSync(dir)) return assets;
    for (const name of fs.readdirSync(dir)) {
        if (!ASSET_PATTERN.test(name)) continue;
        assets.set(name, { body: fs.readFileSync(path.join(dir, name), 'utf8'), type: TYPES[path.extname(name)] });
    }
    return assets;
}

// The server's own pages (ui/: settings, get started) and the dashboard files they reuse, served at /ui/<name>.
const UI_PATTERN = /^(settings\.html|start\.html|invite\.html|settings\.js|start\.js|invite\.js|settings\.css|auth\.css|status\.css)$/;
const UI_SHARED = ['style.css', 'favicon.svg', 'app-html.js', 'app-switcher.js'];

/**
 * @param {string} dir the server's ui/ directory
 * @param {Map<string, { body: string, type: string }>} dashboardAssets what loadDashboardAssets() read
 * @returns {Map<string, { body: string, type: string }>} file name -> contents
 */
function loadUiAssets(dir, dashboardAssets) {
    const assets = new Map();
    for (const name of UI_SHARED) if (dashboardAssets.has(name)) assets.set(name, dashboardAssets.get(name));
    if (!fs.existsSync(dir)) return assets;
    for (const name of fs.readdirSync(dir)) {
        if (UI_PATTERN.test(name)) assets.set(name, { body: fs.readFileSync(path.join(dir, name), 'utf8'), type: TYPES[path.extname(name)] });
    }
    return assets;
}

// The suite's marks (contract 0.38.0, the app switcher), from the pinned copy of the suite's look in docs/design/
// (scripts/sync-design.js), never edited, served as /ui/mark-<client id>.svg. The switcher's own look comes with every
// page's components.css (below).

/**
 * @param {string} dashboardDir the docs/ directory
 * @returns {{ assets: Map<string, { body: string, type: string }>, marks: Set<string> }} nothing when the copy is absent
 */
function loadSuiteMarks(dashboardDir) {
    const assets = new Map();
    const marks = new Set();
    const markDir = path.join(dashboardDir, 'design', 'marks');
    for (const name of fs.existsSync(markDir) ? fs.readdirSync(markDir) : []) {
        const id = name.replace(/\.svg$/, '');
        if (!/^[a-z][a-z0-9-]{1,40}$/.test(id) || !name.endsWith('.svg')) continue;
        assets.set(`mark-${id}.svg`, { body: fs.readFileSync(path.join(markDir, name), 'utf8'), type: TYPES['.svg'] });
        marks.add(id);
    }
    return { assets, marks };
}

// The suite's look for every page (plan-redesign-suity.md, steps S1 and S2): style.css imports design/tokens.css and
// design/components.css and declares Inter from design/fonts/, all relative to itself, and the pages' sidebar shows
// design/marks/di-release.svg, so the server answers them under /t/<tenantId>/design/ and /ui/design/ (and file://
// reads docs/design/ directly). Only these files, from the pinned copy.
const DESIGN_FILES = {
    'tokens.css': TYPES['.css'],
    'components.css': TYPES['.css'],
    'fonts/inter-latin.woff2': 'font/woff2',
    'fonts/inter-latin-ext.woff2': 'font/woff2',
    'marks/di-release.svg': TYPES['.svg'],
};
const STYLE_PATTERN = /^(tokens|components)\.css$/;
const FONT_PATTERN = /^inter-latin(-ext)?\.woff2$/;
const MARK_PATTERN = /^di-release\.svg$/;

/**
 * @param {string} dashboardDir the docs/ directory
 * @returns {Map<string, { body: string | Buffer, type: string }>} path under design/ -> contents; what exists
 */
function loadDesignAssets(dashboardDir) {
    const assets = new Map();
    for (const [name, type] of Object.entries(DESIGN_FILES)) {
        const file = path.join(dashboardDir, 'design', name);
        if (!fs.existsSync(file)) continue;
        assets.set(name, { body: type === 'font/woff2' ? fs.readFileSync(file) : fs.readFileSync(file, 'utf8'), type });
    }
    return assets;
}

module.exports = { loadDashboardAssets, loadUiAssets, loadSuiteMarks, loadDesignAssets, ASSET_PATTERN, STYLE_PATTERN, FONT_PATTERN, MARK_PATTERN };
