// The suite's app switcher (contract 0.38.0, the same menu as DI Decision's): a grid button in the header opening a
// <details> popover with the person's applications from the suite's identity service, read through
// GET /api/tenants/<id>/suite-apps (server/routes/dashboard.js, lib/suite-apps.js). "Your apps": the ones with a role
// and a page; "More in the suite": the rest, dimmed, with why. Shown only under /t/<tenantId>/ for a person signed in
// through the suite in a workspace linked to a suite organization; anywhere else (file://, the sample data, a GitHub
// session, the identity service down) nothing is requested or shown. Its look is the suite's (docs/design/, a pinned
// copy), served as /ui/suite-menu.css and linked only when the menu is shown. Loaded by docs/index.html and by the
// settings page (/ui/app-switcher.js); uses only app-html.js.

const SUITE_SWITCHER_LABEL = 'DI Suite applications';
const SUITE_MENU_STYLESHEET = '/ui/suite-menu.css';
// docs/design/icons/grid.svg, as the copy has it.
const SUITE_GRID_ICON = raw('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="5" r="1.6"/><circle cx="12" cy="5" r="1.6"/><circle cx="19" cy="5" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/><circle cx="5" cy="19" r="1.6"/><circle cx="12" cy="19" r="1.6"/><circle cx="19" cy="19" r="1.6"/></svg>');

/** Up to two initials of an application's name, for a tile without a mark. */
function suiteAppInitials(name){
    const words = String(name).split(/[\s._-]+/).filter(Boolean);
    return words.slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

/** A mark only from this server's own /ui/mark-<id>.svg; anything else falls back to the initials. */
function suiteAppMark(mark){
    return typeof mark === 'string' && /^\/ui\/mark-[a-z][a-z0-9-]{1,40}\.svg$/.test(mark) ? mark : null;
}

/** A page address the contract allows: https (http only on localhost), no user info. */
function suiteAppUrl(url){
    if (typeof url !== 'string') return null;
    try {
        const u = new URL(url);
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
        if (u.username || u.password) return null;
        return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? url : null;
    } catch {
        return null;
    }
}

/**
 * One application's tile: the current one without a link, one without a role or a page dimmed with a note, the
 * others a link to the page the identity service gave.
 *
 * @param {{ app: { app: string, name: string, url: string|null, access: boolean, mark?: string|null }, current: string }} props
 */
function SuiteAppTile({ app, current }){
    const mark = suiteAppMark(app.mark);
    const tile = mark
        ? html`<span class="dis-mark-tile dis-mark-tile--lg" aria-hidden="true"><img src="${mark}" alt=""></span>`
        : html`<span class="dis-mark-tile dis-mark-tile--lg" aria-hidden="true">${suiteAppInitials(app.name)}</span>`;
    const glyph = html`${tile}<span class="dis-swtile__label">${app.name}</span>`;
    if (app.app === current) return html`<span class="dis-swtile is-current" aria-current="page">${glyph}</span>`;
    const url = suiteAppUrl(app.url);
    if (!app.access || !url) {
        const note = !app.access ? 'No access' : 'No page here';
        return html`<span class="dis-swtile is-locked">${glyph}<span class="dis-swtile__note">${note}</span></span>`;
    }
    return html`<a class="dis-swtile" href="${url}" rel="noopener noreferrer">${glyph}</a>`;
}

/**
 * The whole menu. The current application is always in "Your apps", even when the list leaves it out.
 *
 * @param {{ organization: string, current: string, currentName?: string, apps: { app: string, name: string, url: string|null, access: boolean, mark?: string|null }[] }} props
 */
function SuiteSwitcher({ organization, current, currentName = 'DI Release', apps }){
    const all = apps.some((a) => a.app === current) ? apps.slice() : [{ app: current, name: currentName, url: null, access: true, mark: null }, ...apps];
    const mine = all.filter((a) => a.app === current || (a.access && suiteAppUrl(a.url)));
    const more = all.filter((a) => !mine.includes(a));
    const groups = [['Your apps', mine], ['More in the suite', more]]
        .filter(([, group]) => group.length)
        .map(([label, group]) => html`<div class="dis-switcher__label">${label}</div><div class="dis-switcher__grid">${group.map((app) => SuiteAppTile({ app, current }))}</div>`);
    return html`<details class="dis-menu-pop suite-apps-menu"><summary class="settings-link suite-apps-button" aria-label="${SUITE_SWITCHER_LABEL}" title="${SUITE_SWITCHER_LABEL}">${SUITE_GRID_ICON}</summary><div class="dis-switcher"><div class="dis-switcher__head"><span class="dis-switcher__title">DI Suite</span><span class="dis-muted">${organization}</span></div><div class="dis-switcher__card">${groups}</div></div></details>`;
}

/** Whether an answer of /suite-apps is a list to show (the server already checked it against the contract). */
function isSuiteAppsList(data){
    return !!data && typeof data === 'object' && typeof data.organization === 'string' && typeof data.current === 'string'
        && Array.isArray(data.apps) && data.apps.every((a) => a && typeof a.app === 'string' && typeof a.name === 'string' && typeof a.access === 'boolean');
}

/**
 * Asks for the list and, when there is one, links the menu's stylesheet once and shows the menu in `slot`. Closes on
 * Escape and on a click outside. Never throws: without a list the slot stays hidden.
 *
 * @param {{ tenantId: string|null, slot: Element|null, fetchImpl?: typeof fetch, doc?: Document }} input
 * @returns {Promise<boolean>} whether the menu is shown
 */
async function initSuiteSwitcher({ tenantId, slot, fetchImpl = (typeof fetch === 'function' ? fetch : null), doc = (typeof document !== 'undefined' ? document : null) }){
    if (!tenantId || !slot || !fetchImpl || !doc) return false;
    let data = null;
    try {
        const res = await fetchImpl(`/api/tenants/${encodeURIComponent(tenantId)}/suite-apps`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
        if (res.ok) data = await res.json();
    } catch {
        return false;
    }
    if (!isSuiteAppsList(data)) return false;
    if (!doc.querySelector(`link[href="${SUITE_MENU_STYLESHEET}"]`)) {
        const link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.href = SUITE_MENU_STYLESHEET;
        doc.head.appendChild(link);
    }
    slot.innerHTML = SuiteSwitcher(data);
    slot.hidden = false;
    const menu = slot.querySelector('details');
    const close = () => menu && menu.removeAttribute('open');
    doc.addEventListener('click', (e) => { if (menu && menu.open && !menu.contains(e.target)) close(); });
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu && menu.open) close(); });
    return true;
}

if (typeof module !== 'undefined') {
    module.exports = { SuiteSwitcher, SuiteAppTile, suiteAppInitials, suiteAppUrl, suiteAppMark, isSuiteAppsList, initSuiteSwitcher, SUITE_MENU_STYLESHEET };
}
