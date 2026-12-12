/** The views in the menu (dbqm45/pdi docs/plan-redesign-suity.md, decision R1): view id (`#view-<id>`) -> the address
 *  hash, the name the menu, the page title and the top bar show, and the line under the title (`lead`, optional). */
const VIEWS = Object.freeze({
    product: { hash: 'status', title: 'Release status' },
    tech: { hash: 'environments', title: 'Environments', lead: 'Which version runs where, and what a user on each stage actually sees.' },
    history: { hash: 'history', title: 'Deployment history' },
    plan: { hash: 'plan', title: 'Release plan' },
    insights: { hash: 'metrics', title: 'Flow metrics' },
    notes: { hash: 'summary', title: 'Delivery summary' },
});

/** The view an address hash names (`#environments` -> 'tech'), else null. */
function viewFromHash(hash){
    const name = String(hash || '').replace(/^#/, '');
    const found = Object.keys(VIEWS).find((view) => VIEWS[view].hash === name);
    return found || null;
}

function switchToTab(view){
    document.querySelectorAll('.nav-view').forEach(t=> {
        t.classList.remove('is-active');
        t.removeAttribute('aria-current');
    });
    document.querySelectorAll('.view').forEach(v=> v.classList.remove('active'));
    const link = document.querySelector(`.nav-view[data-view="${view}"]`);
    link.classList.add('is-active');
    link.setAttribute('aria-current', 'page');
    document.getElementById('view-' + view).classList.add('active');
    const title = VIEWS[view].title;
    document.getElementById('viewTitle').textContent = title;
    document.getElementById('crumbView').textContent = title;
    document.title = `DI Release — ${title}`;
    const lead = document.getElementById('viewLead');
    if (lead) {
        lead.textContent = VIEWS[view].lead || '';
        lead.hidden = !VIEWS[view].lead;
    }
    // Environments' own buttons (S3a): Compare QA → PROD and Delivery summary.
    const techActions = document.getElementById('techActions');
    if (techActions) {
        techActions.hidden = view !== 'tech';
    }
    // Environments and Deployment history have nothing scoped per-PI (component × environment matrix, deployment
    // timeline, flat flag list) — the global PI selector would be a dead control there, so it's hidden rather than
    // shown but inert.
    // Release plan spans increments too: lines are read from every synced issue, not one PI.
    document.getElementById('globalPiSelectWrap').style.display = view === 'tech' || view === 'history' || view === 'plan' ? 'none' : '';
    // The Sprint scope control only ever affects Release status (issuesInSprintScope() is read by
    // piWorkItemCounts()/renderIssues() alone — see CLAUDE.md's Frontend section) — unlike the PI
    // selector, which Delivery summary and Flow metrics also read. Shown only there, same reasoning as above.
    document.getElementById('sprintSelectWrap').style.display = view === 'product' ? '' : 'none';
}

/** Shows a view and puts its hash in the address (a link to it then opens it), without a history entry per click. */
function showView(view){
    const hash = `#${VIEWS[view].hash}`;
    if (location.hash !== hash && typeof history !== 'undefined' && history.replaceState) {
        history.replaceState(null, '', hash);
    }
    switchToTab(view);
}

/**
 * Populates and wires the one PI selector shared by Product view, Release Notes, and Insights (see
 * CLAUDE.md's Jira issues section — all three render one PI at a time). Options come from
 * `state.jiraIndex.pis` (already sorted newest-first, same order the server's buildJiraIndex() returns); the
 * server-resolved `currentPi()` gets a visible marker so switching away and back is obvious. On change,
 * fetches the newly-selected PI's shard, swaps it into `state.jiraIssues`/`state.selectedPi`, then
 * refreshes+resets both tabs' filters (reusing their own Clear buttons, so there's exactly one place
 * that knows how to reset each tab's filter UI) before re-rendering everything that reads `state.jiraIssues`.
 */
function initGlobalPiSelect(){
    const sel = document.getElementById('globalPiSelect');

    (state.jiraIndex.pis || []).forEach(entry => {
        const o = document.createElement('option');

        o.value = entry.pi;
        const label = entry.label || entry.pi;

        o.textContent = entry.pi === currentPi() ? `${label} (current)` : label;
        sel.appendChild(o);
    });

    sel.value = state.selectedPi || '';

    sel.addEventListener('change', async () => {
        // "Latest request wins" guard against a real race: switching the PI select twice in quick
        // succession fires two overlapping loadJiraIssuesForPi() calls, and nothing guarantees they
        // resolve in the order they were sent — a slower first fetch resolving *after* a faster second
        // one would otherwise silently overwrite state.jiraIssues/selectedPi with stale data while the
        // <select> itself already shows the newer selection. Re-checking sel.value after the await
        // discards a response that's no longer the user's current selection by the time it arrives.
        const requestedPi = sel.value;
        const issues = await loadJiraIssuesForPi(requestedPi);

        if (sel.value !== requestedPi) {
            return;
        }

        state.jiraIssues = issues;
        state.selectedPi = requestedPi;

        refreshSprintSelect();
        refreshProductViewFilterOptions();
        document.getElementById('btnClearFilters').click();

        refreshReleaseNotesFilterOptions();
        resetReleaseNotesFilters();

        if (insightsOn()) {
            renderInsights();
        }
    });
}

/** The behaviour markup asks for with data attributes instead of inline handlers (the page's Content-Security-Policy
 *  allows no inline script): `data-stop-click` keeps a click on a link from also opening the row or card it sits in
 *  (capture phase, before the row's own handler); `data-close-dialog` closes the dialog it is in. */
function initDelegatedHandlers(){
    document.addEventListener('click', e => {
        if (e.target && e.target.closest && e.target.closest('[data-stop-click]')) {
            e.stopPropagation();
        }
    }, true);
    document.addEventListener('click', e => {
        const close = e.target && e.target.closest ? e.target.closest('[data-close-dialog]') : null;
        const dialog = close && close.closest('dialog');
        if (dialog) {
            dialog.close();
        }
    });
}

/** Shows Insights when the workspace turned it on; without a connection with pdi the pdi layer's tab and charts are not
 *  shown at all (design-docs/PDI-GATE-PLAN.pl.md). */
function applyCapabilities(){
    // Insights (Flow metrics) is the workspace's choice; its menu item stays hidden (index.html) until the data says so.
    document.querySelector('.nav-view[data-view="insights"]').hidden = !insightsOn();
    if (!pdiLayerOn()) {
        const planTab = document.querySelector('.nav-view[data-view="plan"]');
        if (planTab) {
            planTab.hidden = true;
        }
        ['chartIntentLeadTime', 'chartReportLeadTime'].forEach(id => {
            const panel = document.getElementById(id);
            const box = panel && panel.closest ? panel.closest('.panel') : null;
            if (box) {
                box.hidden = true;
            }
        });
    }
    settleView();
}

/** Whether the menu shows this view now (Flow metrics and Release plan depend on the data). */
function usableView(view){
    const link = view && document.querySelector(`.nav-view[data-view="${view}"]`);
    return Boolean(link && !link.hidden);
}

/** Once the data says which views exist: the address's view if it has just appeared, the default one if the shown view
 *  has just gone. */
function settleView(){
    const wanted = viewFromHash(location.hash);
    const active = document.querySelector('.nav-view.is-active');
    if (wanted && usableView(wanted) && !(active && active.dataset.view === wanted)) {
        switchToTab(wanted);
    } else if (active && active.hidden) {
        showView(DEFAULT_VIEW);
    }
}

/** The view on load: the address's hash when it names a shown view, else DEFAULT_VIEW; a click on a menu item or a
 *  changed hash (back, a pasted link) shows its view. */
function initTabs(){
    const usable = usableView;
    const fromHash = viewFromHash(location.hash);
    showView(usable(fromHash) ? fromHash : DEFAULT_VIEW);

    document.querySelectorAll('.nav-view').forEach(link=>{
        link.onclick = (e)=> {
            if (e && e.preventDefault) {
                e.preventDefault();
            }
            showView(link.dataset.view);
            // On a phone the menu is folded open by its checkbox: close it once a view is chosen.
            const toggle = document.getElementById('appMenu');
            if (toggle) {
                toggle.checked = false;
            }
        };
    });
    if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('hashchange', () => {
            const view = viewFromHash(location.hash);
            if (usable(view)) {
                switchToTab(view);
            }
        });
    }
}

/**
 * Replaces the browser's native `title` tooltip (plain, unstyled, slow, one fixed look) with a styled one
 * matching the drift modal. Every `title` in the document is moved into `data-tip` and the attribute
 * removed *up front* (and again whenever one is added or reassigned, via a MutationObserver), so the
 * native tooltip can never show — swapping it only on hover and restoring it afterwards let the native one
 * leak through whenever the title came back under a still-hovering pointer (after a click or scroll, or
 * moving between nested titled elements). An empty/cleared title (`el.title = ''`) removes the tip.
 * Text is set via `textContent`, never HTML, and `\n` in it is kept as a line break
 * (`white-space:pre-line`).
 */
function initTooltips(){
    const tip = document.createElement('div');
    const SHOW_DELAY_MS = 250;
    const MARGIN = 8;
    let current = null;
    let timer = null;

    tip.className = 'app-tooltip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);

    function absorbTitle(el){
        if (!el.hasAttribute || !el.hasAttribute('title')) {
            return;
        }

        const text = el.getAttribute('title');

        el.removeAttribute('title');

        if (text) {
            el.dataset.tip = text;

            // An icon-only control (no text, no aria-label) was named by its title — keep it accessible. A plain
            // div or span may carry a name only with a role: an icon or a bar named by its title is an image.
            if (!el.hasAttribute('aria-label') && !(el.textContent || '').trim()) {
                el.setAttribute('aria-label', text);
                if (!el.hasAttribute('role') && /^(DIV|SPAN)$/.test(el.tagName || '')) {
                    el.setAttribute('role', 'img');
                }
            }
        } else {
            delete el.dataset.tip;
        }
    }

    function absorbTree(root){
        if (root.nodeType !== 1) {
            return;
        }

        absorbTitle(root);
        root.querySelectorAll('[title]').forEach(absorbTitle);
    }

    function hide(){
        clearTimeout(timer);
        tip.classList.remove('show');
        current = null;
    }

    function show(el){
        const root = document.documentElement;
        const r = el.getBoundingClientRect();

        tip.textContent = el.dataset.tip;
        tip.style.left = '0px';
        tip.style.top = '0px';
        tip.classList.add('show');

        const t = tip.getBoundingClientRect();
        const left = Math.max(MARGIN, Math.min(r.left + r.width / 2 - t.width / 2, root.clientWidth - t.width - MARGIN));
        const below = r.bottom + MARGIN;
        const top = below + t.height > root.clientHeight - MARGIN ? Math.max(MARGIN, r.top - t.height - MARGIN) : below;

        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    }

    absorbTree(document.documentElement);

    if (typeof MutationObserver === 'function') {
        new MutationObserver(records => records.forEach(rec => {
            if (rec.type === 'attributes') {
                absorbTitle(rec.target);
            } else {
                rec.addedNodes.forEach(absorbTree);
            }
        })).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
    }

    document.addEventListener('mouseover', e => {
        const el = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;

        if (el === current) {
            return;
        }

        hide();

        if (el) {
            current = el;
            timer = setTimeout(() => show(el), SHOW_DELAY_MS);
        }
    });
    document.addEventListener('mouseout', e => {
        if (current && !(e.relatedTarget && current.contains(e.relatedTarget))) {
            hide();
        }
    });
    // A click (e.g. opening the drift modal) or scroll leaves the tooltip pointing at the wrong place.
    document.addEventListener('click', hide, true);
    document.addEventListener('scroll', hide, true);
}

async function init(){
    watchSizes(document.body);
    initDelegatedHandlers();
    initTabs();
    initTooltips();
    state = await loadData();
    applyCapabilities();

    state.selectedPi = state.jiraIndex.currentPi
        || (state.jiraIndex.pis[0] && state.jiraIndex.pis[0].pi)
        || null;
    state.jiraIssues = await loadJiraIssuesForPi(state.selectedPi);

    initGlobalPiSelect();
    refreshSprintSelect();
    initProductView();

    const sel = document.getElementById('filterEnv');

    ENVIRONMENTS.forEach(env=> {
        const o=document.createElement('option');
        o.value = env;
        o.textContent = env.toUpperCase();
        sel.appendChild(o);
    });
    sel.onchange = resetDeployPagination;

    const compSel = document.getElementById('filterComponent');

    [...new Set(state.deployments.map(d=> d.component))].sort().forEach(comp=> {
        const o=document.createElement('option');
        o.value = comp;
        o.textContent = comp;
        compSel.appendChild(o);
    });
    compSel.onchange = resetDeployPagination;

    const rangeSel = document.getElementById('filterDeployRange');

    rangeSel.onchange = resetDeployPagination;

    document.getElementById('btnClearDeployFilters').onclick = () => {
        compSel.value = '';
        sel.value = '';
        // Resets to this view's own default (last 90 days), not "no restriction" — unlike
        // service/environment, where "no restriction" *is* the default.
        rangeSel.value = '90';
        resetDeployPagination();
    };

    document.getElementById('filterFlagSource').onchange = renderFlags;
    const compare = document.getElementById('compareStages');
    if (compare) {
        compare.onclick = compareQaProd;
    }

    document.getElementById('timeline').addEventListener('scroll', function(){
        if (this.scrollTop + this.clientHeight >= this.scrollHeight - 100) {
            const savedScroll = this.scrollTop;

            visibleDeployCount += DEPLOY_PAGE_SIZE;
            renderTimeline();
            this.scrollTop = savedScroll;
        }
    });

    renderMatrix();
    renderTimeline();
    renderFlags();
    renderProductSummary();
    renderIssues();

    initReleaseNotesFilters();
    renderReleaseNotes();
    renderReleasePlan();

    if (insightsOn()) {
        renderInsights();
    }
}
const FALLBACK = buildFallbackData();

init();