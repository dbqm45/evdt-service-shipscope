/* ---------- Data loading: the tenant API, or embedded sample data for a standalone preview ----------
 * Served by the ShipScope server at /t/<tenantId>/, loadData() reads that tenant's data from the API. Opened
 * anywhere else (double-click docs/index.html, any static file server) it shows the built-in FALLBACK dataset
 * (buildFallbackData() in app-fallback.js).
 */

/**
 * When the ShipScope server serves this page at /t/<tenantId>/, the data comes from its API for that tenant, in
 * one request. Null everywhere else (a static file server, file://), where loadData() shows the sample data.
 */
const API_TENANT_ID = (() => {
    const pathname = (typeof location !== 'undefined' && location.pathname) || '';
    const match = /^\/t\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i.exec(pathname);
    return match ? match[1] : null;
})();

const emptyDashboardData = () => ({
    deployments: [], flagsMeta: {}, flagStates: {}, flagFreshness: {}, jiraIndex: { currentPi: null, pis: [] }, flagStateHistory: [],
    componentsOrder: [], issueStatusIndex: {}, issueDeployments: {}, releasePlan: { mode: 'jira', lines: [], plans: [] }, workItemUrls: {}, capabilities: { pdi: false },
});

/**
 * loadData() on a tenant's page. It never falls back to the built-in sample data: there, sample deployments
 * would read as that tenant's own. Signed out (401) it goes through
 * sign-in and back; any other failure shows an empty dashboard with an error badge.
 */
async function loadApiData(tenantId){
    const badge = document.getElementById('statusBadge');
    // Only the server has a settings page (/t/<tenantId>/settings): the menu's Workspace group shows only here.
    document.querySelectorAll('.workspace-nav').forEach((el) => { el.hidden = false; });
    const settingsLink = document.getElementById('settingsLink');
    if (settingsLink) {
        settingsLink.hidden = false;
    }
    // The suite's app switcher (app-switcher.js): asked for beside the data, never awaited; without a list nothing shows.
    if (typeof initSuiteSwitcher === 'function') {
        initSuiteSwitcher({ tenantId, slot: document.getElementById('suiteApps') });
    }
    let res = null;

    try {
        res = await fetch(`/api/tenants/${tenantId}/dashboard-data`, { credentials: 'same-origin' });
    } catch (e) {
        res = null;
    }

    if (res && res.status === 401) {
        location.assign(`/auth/login?returnTo=${encodeURIComponent(location.pathname)}`);
        return new Promise(() => {}); // the page is navigating away; render nothing in the meantime
    }

    if (!res || !res.ok) {
        badge.classList.add('fallback');
        badge.title = 'Could not load this tenant\'s data — reload the page to try again';
        document.getElementById('statusBadgeLabel').textContent = 'Error';
        document.getElementById('statusBadgeTime').textContent = 'source: ShipScope API';

        return { ...emptyDashboardData(), jiraBrowseUrl: null, isFallback: false };
    }

    const data = await res.json();
    badge.classList.toggle('fallback', !!data.mock);
    badge.title = data.mock ? 'Sample data from a local server started with npm run dev:mock' : '';
    document.getElementById('statusBadgeLabel').textContent = data.mock ? 'Mock' : 'Live';
    document.getElementById('statusBadgeTime').textContent = data.mock
        ? 'source: sample data'
        : data.lastSyncedAt ? `synced ${fmtTime(data.lastSyncedAt)} · source: ShipScope API` : 'source: ShipScope API';

    showWorkspace(data.workspace);

    // A new workspace's dashboard is empty: point at what's left to set up rather than a blank page.
    const nothingYet = !(data.deployments || []).length && !Object.keys(data.flagsMeta || {}).length && !((data.jiraIndex || {}).pis || []).length;
    const setupBanner = document.getElementById('setupBanner');
    if (setupBanner) {
        setupBanner.hidden = !nothingYet;
    }

    // `jiraBrowseUrl: null` until Jira is connected: issue keys are then shown unlinked.
    return { ...emptyDashboardData(), jiraBrowseUrl: null, ...data, isFallback: false };
}

/** The workspace's name and the person's role in it, in the menu and the top bar (`workspace` of the dashboard data). */
function showWorkspace(workspace){
    if (!workspace || typeof workspace.name !== 'string') {
        return;
    }
    const role = workspace.role === 'admin' ? 'Admin' : 'Member';
    [['workspaceName', workspace.name], ['crumbWorkspace', workspace.name], ['workspaceRole', role]].forEach(([id, text]) => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = text;
        }
    });
}

async function loadData(){
    if (API_TENANT_ID) return loadApiData(API_TENANT_ID);

    const badge = document.getElementById('statusBadge');
    badge.classList.add('fallback');
    badge.title = 'Sample data — open a workspace on the ShipScope server to see real data';
    document.getElementById('statusBadgeLabel').textContent = 'Sample';
    document.getElementById('statusBadgeTime').textContent = 'built-in preview data';

    return { ...FALLBACK, isFallback: true };
}

/** Fetches one PI's Jira issues — the per-PI shard named in `state.jiraIndex.pis` (or, in fallback mode,
 *  the matching slice of the embedded seed data) — and returns a plain array. Called once up front for
 *  the initial PI (see init()) and again whenever the global PI select changes. Never touches
 *  `state.jiraIssues` itself, so callers can swap it in only once the fetch actually resolves. */
async function loadJiraIssuesForPi(pi){
    if (!pi) return [];

    if (state.isFallback) {
        return FALLBACK.jiraIssuesByPi.get(pi) || [];
    }

    const entry = state.jiraIndex.pis.find(e => e.pi === pi);

    if (!entry) return [];

    return fetch(`/api/tenants/${API_TENANT_ID}/jira-issues?pi=${encodeURIComponent(pi)}`, { credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : []).catch(() => []);
}

