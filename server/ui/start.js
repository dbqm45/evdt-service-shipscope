// The first-run wizard (S3b of the suite's redesign, the canvas board "SoftOnboarding"). Step 1 is signing in, which
// happens before this page. /start is step 2: which sources DI Release reads, and the workspace's name; Continue
// creates the workspace. /t/<tenantId>/start holds steps 3 and 4 (#connect, #invite): connect each source picked
// (the GitHub App and its repositories, Jira, a flag source with a token) and invite the team. Everything goes through
// the routes Settings already uses, which enforce the roles; Settings → Getting started stays for whatever is left.
// A classic script after app-html.js (`html`, `raw`): the pages' Content-Security-Policy allows no inline script.

const WIZARD_TENANT_ID = (() => {
    const match = /^\/t\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/start\/?$/i.exec(
        (typeof location !== 'undefined' && location.pathname) || ''
    );
    return match ? match[1] : null;
})();

const WIZARD_STEPS = 4;

const WIZARD_ICONS = Object.freeze({
    step: raw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5V12h8.5"/></svg>'),
    github: raw('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19c1.5-4 4-7 9-9l3-5 2 2-5 3c-2 5-5 7.5-9 9"/><path d="M9 15l-3-3"/><path d="M14 10l.01.01"/></svg>'),
    jira: raw('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>'),
    flags: raw('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="5" rx="2.5"/><circle cx="16" cy="7.5" r="1.2"/><rect x="3.5" y="14" width="17" height="5" rx="2.5"/><circle cx="8" cy="16.5" r="1.2"/></svg>'),
    invite: raw('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19c.8-3.2 3.2-5 6-5s5.2 1.8 6 5"/><path d="M18 8v6M15 11h6"/></svg>'),
    ok: raw('<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'),
    waiting: raw('<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>'),
    arrow: raw('<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>'),
});

/** The sources step 2 offers (D2): GitHub deployments always, Jira issues and feature flags by choice. */
const WIZARD_SOURCES = Object.freeze([
    { id: 'github', title: 'GitHub deployments', text: 'What reached test, QA and PROD, and when', required: true },
    { id: 'jira', title: 'Jira issues', text: 'Stories, sprints and increments from your boards', feature: 'jira' },
    { id: 'flags', title: 'Feature flags', text: 'Who actually sees a change, per environment' },
]);

/**
 * The sources picked, in the order step 2 shows them: GitHub always, unknown ids dropped.
 *
 * @param {string[]|null|undefined} list
 * @returns {string[]}
 */
function pickedSources(list){
    const wanted = new Set(Array.isArray(list) ? list : []);
    wanted.add('github');
    return WIZARD_SOURCES.map(s => s.id).filter(id => wanted.has(id));
}

/** @param {number} n @returns {string} "1 source selected" */
function sourceCountText(n){
    return `${n} source${n === 1 ? '' : 's'} selected`;
}

/** Where the choice of sources is kept between step 2 and the GitHub/Jira round trips of step 3. */
function wizardStorageKey(tenantId){
    return `shipscope.wizard.${tenantId}`;
}

/** The step's chip, title and lead, as on the canvas. */
function WizardHead({ step, title, lead }){
    return html`<div class="wizard-head">
        <span class="wizard-step">${WIZARD_ICONS.step} Step ${step} of ${WIZARD_STEPS}</span>
        <h1 class="dis-h1 wizard-title">${title}</h1>
        <p class="dis-lead wizard-lead">${lead}</p>
    </div>`;
}

function WizardError({ error }){
    return error ? html`<p class="wizard-error" role="alert">${error}</p>` : '';
}

/** A small state pill: connected (ok) or not yet (waiting). */
function WizardPill({ ok, label }){
    return html`<span class="dis-pill dis-pill--${ok ? 'ok' : 'waiting'}">${ok ? WIZARD_ICONS.ok : WIZARD_ICONS.waiting} ${label}</span>`;
}

/**
 * Step 2: the source cards and the workspace's name (no description: decided for S3). A source this server has no
 * connection for (Jira without Atlassian settings) is shown, but cannot be picked.
 *
 * @param {{ features: { githubApp?: boolean, jira?: boolean } | null, picked: string[], name: string, error?: string|null, busy?: boolean }} props
 * @returns {object} an `html` result
 */
function renderSourcesStep({ features, picked, name, error = null, busy = false }){
    const chosen = new Set(pickedSources(picked));
    const cards = WIZARD_SOURCES.map(source => {
        const unavailable = source.feature && features && !features[source.feature];
        const on = chosen.has(source.id) && !unavailable;

        return html`<label class="wizard-source${on ? ' wizard-source--on' : ''}${unavailable ? ' wizard-source--off' : ''}">
            <span class="wizard-source__icon">${WIZARD_ICONS[source.id]}</span>
            <span class="wizard-source__text">
                <span class="wizard-source__title">${source.title}${source.required ? html` <span class="dis-tag">Required</span>` : ''}</span>
                <span class="wizard-source__note">${unavailable ? 'Not set up on this server' : source.text}</span>
            </span>
            <input type="checkbox" class="wizard-source__check" name="source" value="${source.id}" data-action="toggle-source"${on ? raw(' checked') : ''}${source.required || unavailable ? raw(' disabled') : ''}>
        </label>`;
    });
    const count = WIZARD_SOURCES.filter(s => chosen.has(s.id) && !(s.feature && features && !features[s.feature])).length;

    return html`${WizardHead({ step: 2, title: 'Connect your delivery data', lead: 'Pick the sources DI Release reads. You can add more later.' })}
    <form class="wizard-form" data-action="create-workspace">
        <div class="wizard-sources">${cards}</div>
        <div class="wizard-rule"><span>Workspace details</span></div>
        <div class="wizard-narrow">
            <label class="dis-field"><span class="dis-label">Workspace name</span>
                <input class="dis-input wizard-input" name="name" required maxlength="200" autocomplete="organization" placeholder="EV Platform" value="${name}">
            </label>
            <p class="dis-hint">A workspace holds your team's repositories, Jira boards and feature flags. You will be its admin and can invite others.
                Joining an existing workspace? Open the invitation link you were sent instead.</p>
            ${WizardError({ error })}
            <div class="wizard-foot">
                <span class="wizard-count">${sourceCountText(count)}</span>
                <button type="submit" class="dis-btn dis-btn--primary"${busy ? raw(' disabled') : ''}>Continue ${WIZARD_ICONS.arrow}</button>
            </div>
        </div>
    </form>`;
}

/** Whether step 3 is done enough to go on: GitHub linked with at least one tracked repository (or no GitHub App here). */
function connectReady({ features, github }){
    if (features && features.githubApp === false) {
        return true;
    }
    return !!(github && github.repos && github.repos.length);
}

/** Step 3's GitHub card: install the App, then choose the repositories it sees. */
function GitHubConnectCard({ tenantId, features, github, installationRepos }){
    if (features && features.githubApp === false) {
        return html`<section class="dis-card wizard-card">
            <div class="wizard-card__head"><span class="wizard-source__icon">${WIZARD_ICONS.github}</span><h2 class="wizard-card__title">GitHub deployments</h2></div>
            <p class="dis-hint">This server has no GitHub App configured, so deployments cannot be read yet. Its operator sets it up (server/README.md).</p>
        </section>`;
    }
    const installations = (github && github.installations) || [];
    const tracked = new Set(((github && github.repos) || []).map(r => r.repoId));
    const install = `/tenants/${tenantId}/github/install?from=start`;
    const lists = installations.map(inst => {
        const repos = installationRepos[inst.installationId];
        let body;

        if (repos === undefined) {
            body = html`<p class="dis-hint">Loading repositories…</p>`;
        } else if (repos.error) {
            body = html`<p class="wizard-error">${repos.error}</p>`;
        } else if (!repos.length) {
            body = html`<p class="dis-hint">The App sees no repository of ${inst.accountLogin} yet: give it access on GitHub.</p>`;
        } else {
            body = html`<ul class="wizard-repos">${repos.map(repo => {
                const on = tracked.has(repo.id);
                return html`<li class="wizard-repo">
                    <span class="dis-mono wizard-repo__name">${repo.fullName}</span>
                    ${on
                        ? html`<button type="button" class="dis-btn dis-btn--sm dis-btn--ghost" data-action="untrack-repo" data-repo-id="${repo.id}">${WIZARD_ICONS.ok} Tracked</button>`
                        : html`<button type="button" class="dis-btn dis-btn--sm" data-action="track-repo" data-repo-id="${repo.id}" data-installation-id="${inst.installationId}">Track</button>`}
                </li>`;
            })}</ul>`;
        }

        return html`<div class="wizard-install"><p class="wizard-install__name">${inst.accountLogin}</p>${body}</div>`;
    });

    return html`<section class="dis-card wizard-card">
        <div class="wizard-card__head">
            <span class="wizard-source__icon">${WIZARD_ICONS.github}</span>
            <h2 class="wizard-card__title">GitHub deployments</h2>
            ${WizardPill({ ok: tracked.size > 0, label: tracked.size ? `${tracked.size} tracked` : installations.length ? 'Choose repositories' : 'Not connected' })}
        </div>
        ${installations.length
            ? html`<p class="dis-hint">Track the repositories whose deployments DI Release should read.</p>${lists}
                <p class="wizard-more"><a href="${install}">Add another GitHub account</a></p>`
            : html`<p class="dis-hint">Install DI Release's GitHub App on the account that owns your repositories. GitHub brings you back here.</p>
                <div class="wizard-card__actions"><a class="dis-btn dis-btn--primary" href="${install}">Install the GitHub App</a></div>`}
    </section>`;
}

/** Step 3's Jira card: connect through Atlassian; the site and boards are chosen in Settings → Jira. */
function JiraConnectCard({ tenantId, features, jira }){
    const head = (ok, label) => html`<div class="wizard-card__head">
        <span class="wizard-source__icon">${WIZARD_ICONS.jira}</span><h2 class="wizard-card__title">Jira issues</h2>${WizardPill({ ok, label })}
    </div>`;

    if (features && features.jira === false) {
        return html`<section class="dis-card wizard-card">${head(false, 'Not available')}<p class="dis-hint">This server has no Atlassian app configured.</p></section>`;
    }
    if (jira && jira.connected) {
        return html`<section class="dis-card wizard-card">${head(true, 'Connected')}
            <p class="dis-hint">${jira.site ? html`Connected to ${jira.site.name || jira.site.url}.` : 'Choose your Jira site.'} Pick the boards to read in
                <a href="/t/${tenantId}/settings#jira">Settings → Jira</a>.</p>
        </section>`;
    }

    return html`<section class="dis-card wizard-card">${head(false, 'Not connected')}
        <p class="dis-hint">Sign in to Atlassian and allow DI Release to read your Jira issues. Atlassian brings you back here.</p>
        <div class="wizard-card__actions"><a class="dis-btn dis-btn--primary" href="/tenants/${tenantId}/jira/connect?from=start">Connect Jira</a></div>
    </section>`;
}

/** Step 3's flags card: the recommended path, a source with a token, covering every tracked repository. */
function FlagsConnectCard({ flagSources, github, once }){
    const sources = flagSources || [];
    const repos = (github && github.repos) || [];
    const head = html`<div class="wizard-card__head">
        <span class="wizard-source__icon">${WIZARD_ICONS.flags}</span><h2 class="wizard-card__title">Feature flags</h2>
        ${WizardPill({ ok: sources.length > 0, label: sources.length ? `${sources.length} source${sources.length === 1 ? '' : 's'}` : 'No source yet' })}
    </div>`;
    const token = once && once.token
        ? html`<div class="wizard-secret">
            <p class="dis-label">The token for ${once.name}: shown once, copy it now</p>
            <input class="dis-input dis-mono wizard-input" readonly value="${once.token}" aria-label="Ingest token">
            <p class="dis-hint">Your pipeline sends the flags' state with it to <span class="dis-mono">POST /api/flags/ingest</span> (ONBOARDING.md, the flags adapter).</p>
        </div>`
        : '';

    if (sources.length) {
        return html`<section class="dis-card wizard-card">${head}${token}
            <p class="dis-hint">More sources, reading flags from code or an endpoint: Settings → Sources.</p>
        </section>`;
    }

    return html`<section class="dis-card wizard-card">${head}
        <p class="dis-hint">A source sends the full state of its flags per environment with its own token${repos.length ? ` and covers the ${repos.length} tracked repositor${repos.length === 1 ? 'y' : 'ies'}` : ''}.</p>
        <form class="wizard-inline" data-action="create-flag-source">
            <label class="dis-field"><span class="dis-label">Name</span><input class="dis-input" name="name" required maxlength="100" value="Feature flags"></label>
            <label class="dis-field"><span class="dis-label">Kind</span>
                <select class="dis-input" name="kind"><option value="runtime">Runtime (a flag service)</option><option value="build">Build (a file in the code)</option></select>
            </label>
            <button type="submit" class="dis-btn">Create source and token</button>
        </form>
    </section>`;
}

/**
 * Step 3: one card per source picked, with its state from the routes Settings uses.
 *
 * @param {{ tenantId: string, features: object|null, picked: string[], github: object|null, installationRepos: object, jira: object|null, flagSources: object[]|null, once?: object|null, error?: string|null }} props
 * @returns {object} an `html` result
 */
function renderConnectStep({ tenantId, features, picked, github, installationRepos = {}, jira, flagSources, once = null, error = null }){
    const chosen = new Set(pickedSources(picked));
    const ready = connectReady({ features, github });

    return html`${WizardHead({ step: 3, title: 'Connect your sources', lead: 'Each source you picked, and whether it is connected. You can finish the rest in Settings later.' })}
    <div class="wizard-stack">
        ${GitHubConnectCard({ tenantId, features, github, installationRepos })}
        ${chosen.has('jira') ? JiraConnectCard({ tenantId, features, jira }) : ''}
        ${chosen.has('flags') ? FlagsConnectCard({ flagSources, github, once }) : ''}
    </div>
    <div class="wizard-narrow">
        ${WizardError({ error })}
        <div class="wizard-foot">
            <a class="dis-btn dis-btn--ghost" href="/t/${tenantId}/settings#getting-started">Finish later in Settings</a>
            <span class="wizard-count">${ready ? '' : 'Track a repository to go on'}</span>
            ${ready
                ? html`<a class="dis-btn dis-btn--primary" href="#invite">Continue ${WIZARD_ICONS.arrow}</a>`
                : html`<button type="button" class="dis-btn dis-btn--primary" disabled>Continue ${WIZARD_ICONS.arrow}</button>`}
        </div>
    </div>`;
}

/**
 * Step 4: an invitation link for the team, what is connected, and the way to the dashboard.
 *
 * @param {{ tenantId: string, picked: string[], github: object|null, jira: object|null, flagSources: object[]|null, invitation?: { url: string, role: string }|null, error?: string|null }} props
 * @returns {object} an `html` result
 */
function renderInviteStep({ tenantId, picked, github, jira, flagSources, invitation = null, error = null }){
    const chosen = new Set(pickedSources(picked));
    const tracked = ((github && github.repos) || []).length;
    const summary = [
        { label: 'GitHub', ok: tracked > 0, text: tracked ? `${tracked} repositor${tracked === 1 ? 'y' : 'ies'} tracked` : 'no repository tracked' },
        chosen.has('jira') ? { label: 'Jira', ok: !!(jira && jira.connected), text: jira && jira.connected ? 'connected' : 'not connected' } : null,
        chosen.has('flags') ? { label: 'Feature flags', ok: !!(flagSources && flagSources.length), text: flagSources && flagSources.length ? `${flagSources.length} source${flagSources.length === 1 ? '' : 's'}` : 'no source yet' } : null,
    ].filter(Boolean);

    return html`${WizardHead({ step: 4, title: 'Invite your team', lead: 'Send your team a link to join the workspace. Each link works once and expires in a week.' })}
    <div class="wizard-stack">
        <section class="dis-card wizard-card">
            <div class="wizard-card__head"><span class="wizard-source__icon">${WIZARD_ICONS.invite}</span><h2 class="wizard-card__title">Invitation link</h2></div>
            <form class="wizard-inline" data-action="create-invitation">
                <label class="dis-field"><span class="dis-label">Role</span>
                    <select class="dis-input" name="role"><option value="member">Member: reads the dashboard</option><option value="admin">Admin: also changes settings</option></select>
                </label>
                <button type="submit" class="dis-btn">Create link</button>
            </form>
            ${invitation ? html`<div class="wizard-secret">
                <p class="dis-label">Link for a new ${invitation.role}</p>
                <input class="dis-input dis-mono wizard-input" readonly value="${invitation.url}" aria-label="Invitation link">
            </div>` : ''}
        </section>
        <section class="dis-card wizard-card">
            <div class="wizard-card__head"><h2 class="wizard-card__title">What is connected</h2></div>
            <ul class="wizard-summary">${summary.map(s => html`<li><span>${s.label}</span>${WizardPill({ ok: s.ok, label: s.text })}</li>`)}</ul>
        </section>
    </div>
    <div class="wizard-narrow">
        ${WizardError({ error })}
        <div class="wizard-foot">
            <a class="dis-btn" href="#connect">Back</a>
            <a class="dis-btn dis-btn--ghost" href="/t/${tenantId}/settings">Settings</a>
            <a class="dis-btn dis-btn--primary" href="/t/${tenantId}/">Open the dashboard ${WIZARD_ICONS.arrow}</a>
        </div>
    </div>`;
}

/* ---------- The page: state, requests and events ---------- */

const wizardState = {
    tenantId: WIZARD_TENANT_ID, features: null, picked: WIZARD_SOURCES.map(s => s.id), name: '', error: null, busy: false,
    github: null, installationRepos: {}, jira: null, flagSources: null, once: null, invitation: null,
};

async function wizardApi(method, path, body){
    const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) {
        location.assign(`/auth/login?returnTo=${encodeURIComponent(location.pathname)}`);
        throw new Error('Not signed in');
    }
    if (res.status === 204) {
        return null;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(json.error || `Request failed (HTTP ${res.status})`);
    }
    return json;
}

function readPicked(tenantId){
    try {
        return JSON.parse(localStorage.getItem(wizardStorageKey(tenantId)) || 'null') || WIZARD_SOURCES.map(s => s.id);
    } catch (err) {
        return WIZARD_SOURCES.map(s => s.id);
    }
}

function wizardStep(){
    if (!wizardState.tenantId) {
        return 2;
    }
    return typeof location !== 'undefined' && location.hash === '#invite' ? 4 : 3;
}

function renderWizard(){
    const root = document.getElementById('wizard');
    const step = wizardStep();
    const s = wizardState;

    if (step === 2) {
        root.innerHTML = renderSourcesStep(s);
    } else if (step === 3) {
        root.innerHTML = renderConnectStep(s);
    } else {
        root.innerHTML = renderInviteStep(s);
    }
    document.title = `DI Release — ${step === 2 ? 'Get started' : step === 3 ? 'Connect your sources' : 'Invite your team'}`;
}

/** Reads what steps 3 and 4 show; each part on its own, so one failure leaves the rest. */
async function loadWizard(){
    const s = wizardState;
    const id = s.tenantId;
    const fail = err => { s.error = err.message; };

    s.features = await wizardApi('GET', '/api/features').catch(() => null);
    s.github = await wizardApi('GET', `/tenants/${id}/github`).catch(err => { fail(err); return null; });
    if (s.features && s.features.jira) {
        s.jira = await wizardApi('GET', `/tenants/${id}/jira`).catch(() => null);
    }
    s.flagSources = await wizardApi('GET', `/tenants/${id}/flag-sources`).then(r => r.sources).catch(() => null);
    renderWizard();
    await Promise.all(((s.github && s.github.installations) || []).map(async inst => {
        s.installationRepos[inst.installationId] = await wizardApi('GET', `/tenants/${id}/github/installations/${inst.installationId}/repositories`)
            .then(r => r.repositories)
            .catch(err => ({ error: err.message }));
    }));
    renderWizard();
}

/** The wizard's actions, by `data-action`. Each returns once the state holds the answer; the caller re-renders. */
const wizardActions = {
    async 'create-workspace'(form){
        const name = form.elements.namedItem('name').value.trim();
        wizardState.busy = true;
        const body = await wizardApi('POST', '/tenants', { name });
        const picked = pickedSources(wizardState.picked);
        try {
            localStorage.setItem(wizardStorageKey(body.tenant.id), JSON.stringify(picked));
        } catch (err) {
            // Without storage step 3 shows every source; nothing is lost.
        }
        location.assign(`/t/${body.tenant.id}/start`);
    },
    async 'track-repo'(button){
        const id = wizardState.tenantId;
        await wizardApi('PUT', `/tenants/${id}/github/repos/${button.dataset.repoId}`, { installationId: Number(button.dataset.installationId) });
        wizardState.github = await wizardApi('GET', `/tenants/${id}/github`);
    },
    async 'untrack-repo'(button){
        const id = wizardState.tenantId;
        await wizardApi('DELETE', `/tenants/${id}/github/repos/${button.dataset.repoId}`);
        wizardState.github = await wizardApi('GET', `/tenants/${id}/github`);
    },
    async 'create-flag-source'(form){
        const id = wizardState.tenantId;
        const name = form.elements.namedItem('name').value.trim();
        const kind = form.elements.namedItem('kind').value;
        const repoIds = ((wizardState.github && wizardState.github.repos) || []).map(r => r.repoId);
        const created = await wizardApi('POST', `/tenants/${id}/flag-sources`, { name, kind, ...(repoIds.length ? { repoIds } : {}) });
        // The route answers the new token as { id, token, expiresAt, environments }; only its value is shown, once.
        wizardState.once = { name: created.source.name, token: created.token && created.token.token };
        wizardState.flagSources = (await wizardApi('GET', `/tenants/${id}/flag-sources`)).sources;
    },
    async 'create-invitation'(form){
        const role = form.elements.namedItem('role').value;
        const created = await wizardApi('POST', `/tenants/${wizardState.tenantId}/invitations`, { role });
        wizardState.invitation = { url: created.url, role: created.invitation.role };
    },
};

async function runWizardAction(action, target){
    wizardState.error = null;
    try {
        await wizardActions[action](target);
    } catch (err) {
        wizardState.error = err.message;
    }
    wizardState.busy = false;
    renderWizard();
}

function wireWizard(root){
    root.addEventListener('change', event => {
        const box = event.target.closest && event.target.closest('[data-action="toggle-source"]');
        if (!box) {
            return;
        }
        const name = root.querySelector('input[name="name"]');
        wizardState.name = name ? name.value : wizardState.name;
        wizardState.picked = [...root.querySelectorAll('input[name="source"]:checked')].map(b => b.value);
        renderWizard();
    });
    root.addEventListener('submit', event => {
        const form = event.target.closest('form[data-action]');
        if (!form || !wizardActions[form.dataset.action]) {
            return;
        }
        event.preventDefault();
        runWizardAction(form.dataset.action, form);
    });
    root.addEventListener('click', event => {
        const button = event.target.closest && event.target.closest('button[data-action]');
        if (button && wizardActions[button.dataset.action]) {
            runWizardAction(button.dataset.action, button);
        }
    });
}

async function initWizard(){
    const root = document.getElementById('wizard');
    wireWizard(root);
    if (wizardState.tenantId) {
        wizardState.picked = readPicked(wizardState.tenantId);
        window.addEventListener('hashchange', () => { wizardState.error = null; renderWizard(); window.scrollTo(0, 0); });
        renderWizard();
        await loadWizard();
        return;
    }
    renderWizard();
    wizardState.features = await wizardApi('GET', '/api/features').catch(() => null);
    renderWizard();
}

if (typeof module !== 'undefined') {
    module.exports = {
        WIZARD_SOURCES, pickedSources, sourceCountText, wizardStorageKey, renderSourcesStep, renderConnectStep, renderInviteStep,
        connectReady, wizardActions, wizardState, runWizardAction,
    };
} else {
    initWizard();
}
