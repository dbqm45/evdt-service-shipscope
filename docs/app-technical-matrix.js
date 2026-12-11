// Environments (Technical view, S3a of the suite's redesign): a card per stage with one state per service, the
// "Drift between stages" panel, the newest deployments, and the drift modal. Split out of app-technical.js (design-docs/REPORT_ARCH.md, Problem 5 / priority H) --
// uses the shared helpers (componentMeta, componentKind, ...) that stay in app-technical.js itself.

/* ---------- Rendering: technical view ---------- */
/** True when a record's `driftBehind` says its code differs from the previous stage. New records carry `diff`
 *  (tree comparison, see server/lib/env-drift.js); records written before it existed only carry the raw
 *  commit counts, which still count as drift so older data keeps showing the marker. */
function hasDrift(drift){
    return !!(drift && (drift.diff || drift.commitCount || drift.untestedCommitCount));
}

/** The earlier env (lower-case) a `driftBehind` entry was compared against — both count fields name the same one. */
function driftComparedEnv(drift){
    return (drift && (drift.behindEnv || drift.untestedIn)) || '';
}

/** The newest record of a service on a stage, whatever its outcome (currentVersion() takes only successful ones). */
function latestDeployment(component, environment){
    return state.deployments
        .filter(d => d.component === component && d.environment === environment)
        .sort((a, b) => new Date(b.deployedAt) - new Date(a.deployedAt))[0] || null;
}

/** The flags that have a value for this service on this stage: the server's per-service states (ADR-003), or — for
 *  data without them — the flags whose metadata lists the service. */
function componentFlagKeys(component, env){
    if (state.flagStatesByComponent) {
        return Object.keys(state.flagStatesByComponent).filter(key => state.flagStatesByComponent[key]?.[env]?.[component]).sort();
    }

    return Object.entries(state.flagsMeta || {}).filter(([, f]) => (f.components || []).includes(component)).map(([key]) => key).sort();
}

/**
 * What one service on one stage is, as a single state (S3a, the Environments screen): the newest deployment failed
 * → Failed; the running one is a rollback → Rolled back (`note`: the version it replaced); else by its flags there —
 * every one on → Released, every one off → Hidden, anything else → Partial, none → Deployed. Null when the stage has
 * no deployment of the service at all.
 *
 * @param {string} component
 * @param {string} env
 * @returns {{ kind: 'failed'|'rolledback'|'released'|'hidden'|'partial'|'deployed', label: string, tone: string, note: string, title: string } | null}
 */
function serviceStageState(component, env){
    const latest = latestDeployment(component, env);
    const current = currentVersion(component, env);

    if (!latest) {
        return null;
    }
    if (latest.status !== 'success') {
        const note = current && current.version !== latest.version ? `${latest.version} failed` : '';

        return { kind: 'failed', label: 'Failed', tone: 'problem', note, title: `The newest deployment${latest.version ? ` (${latest.version})` : ''} failed ${relTime(latest.deployedAt)}` };
    }
    if (current.rollback) {
        const earlier = componentDeployments(component, env)
            .filter(d => new Date(d.deployedAt) < new Date(current.deployedAt))
            .sort((a, b) => new Date(b.deployedAt) - new Date(a.deployedAt))[0];

        return { kind: 'rolledback', label: 'Rolled back', tone: 'problem', note: earlier && earlier.version !== current.version ? `was ${earlier.version}` : '', title: `Rolled back ${relTime(current.deployedAt)}` };
    }

    const values = componentFlagKeys(component, env).map(key => flagStateFor(key, component, env)).filter(Boolean);
    const on = values.filter(v => v.state === 'on').length;
    const off = values.filter(v => v.state === 'off').length;
    const counts = `${values.length} flag${values.length === 1 ? '' : 's'}: ${on} on, ${off} off${values.length - on - off ? `, ${values.length - on - off} partly on` : ''}`;

    if (!values.length) {
        return { kind: 'deployed', label: 'Deployed', tone: 'ok', note: '', title: 'Deployed; no flag of this service is known here' };
    }
    if (on === values.length) {
        return { kind: 'released', label: 'Released', tone: 'ok', note: '', title: `Users see it — ${counts}` };
    }
    if (off === values.length) {
        return { kind: 'hidden', label: 'Hidden', tone: 'neutral', note: '', title: `Deployed, behind its flags — ${counts}` };
    }

    return { kind: 'partial', label: 'Partial', tone: 'waiting', note: '', title: `Some of it is visible — ${counts}` };
}

/** The head of one env card: the stage's chip and name, when it was last deployed to, and how many services. */
function envCardHeaderHtml(env, components){
    const latest = state.deployments
        .filter(d => d.environment === env)
        .reduce((a, b) => (!a || new Date(b.deployedAt) > new Date(a.deployedAt) ? b : a), null);

    return EnvCardHeader({ env, lastDeploy: latest ? `last deploy ${relTime(latest.deployedAt)}` : 'no deployments yet', serviceCount: components.length });
}

/** The name's tooltip: the repo and, when the service catalog (AN4) names it, each service with its owner
 *  (`charging-app: Anna, deputy Marek`) — information, not a permission. */
function componentTitleText(meta){
    if (!meta) {
        return '';
    }
    const lines = meta.description ? [meta.description] : [];
    for (const s of meta.services || []) {
        const deputy = s.deputy && s.deputy.name ? `, deputy ${s.deputy.name}` : '';
        lines.push(`${s.service}${s.status === 'deprecated' ? ' [deprecated]' : ''}: ${s.owner && s.owner.name ? s.owner.name : '?'}${deputy}`);
    }
    return lines.join('\n');
}

/** One `.comp-row` for a service in one env card: its name and version, a note ("was 2.9.0", "FE on, BE off") and
 *  the state pill (serviceStageState()); clicking it opens that service and stage in Deployment history.
 *  `frontendAhead`: this service is the frontend of an "FE on, BE off" warning on this stage. */
function buildComponentRow(comp, env, frontendAhead = false){
    const d = currentVersion(comp, env);
    const stage = serviceStageState(comp, env);
    const row = document.createElement('div');
    const meta = componentMeta(comp);
    const nameProps = {
        name: comp,
        description: componentTitleText(meta),
        // Explicitly false (not just missing/unconfirmed): the service has flags ShipScope does not track yet.
        flagsNotTracked: !!meta && meta.featureFlagsIncluded === false,
    };

    row.className = 'comp-row';

    if (!stage) {
        row.classList.add('comp-row-empty');
        row.innerHTML = ServiceRowContent({ ...nameProps, version: '', note: 'not deployed', pill: '' });

        return row;
    }

    const notes = [stage.note, frontendAhead ? 'FE on, BE off' : '', d && d.skippedEnv ? `skipped ${d.skippedEnv.toUpperCase()}` : ''].filter(Boolean);

    row.dataset.status = (latestDeployment(comp, env) || {}).status || '';
    row.innerHTML = ServiceRowContent({
        ...nameProps,
        version: d ? VersionLink({ version: d.version, url: d.commitUrl, stopClick: true }) : '',
        note: notes.join(' · '),
        pill: StagePill({ label: stage.label, tone: stage.tone, title: stage.title }),
    });
    row.onclick = () => {
        document.getElementById('filterEnv').value = env;
        document.getElementById('filterComponent').value = comp;
        // The card shows the single latest record regardless of age (see renderTimeline()'s cutoff comment) — clear
        // any active date-range filter so the jump can never land on an empty "No activity" list.
        document.getElementById('filterDeployRange').value = '';
        resetDeployPagination();
        // The history is a view of its own (Deployment history in the menu): open it on that service and stage.
        if (typeof showView === 'function') {
            showView('history');
        }
    };

    return row;
}

/** Where the code of each stage differs from the stage before (the records' `driftBehind`, server/lib/env-drift.js),
 *  one item per service and stage, in the cards' order. Each carries what openDriftModal() takes (`modal`). */
function stageDriftItems(){
    const components = orderedComponents([...new Set(state.deployments.map(d => d.component))]);
    const items = [];

    ENVIRONMENTS.slice(1).forEach(env => components.forEach(component => {
        const d = currentVersion(component, env);

        if (!d || !hasDrift(d.driftBehind)) {
            return;
        }

        const drift = d.driftBehind;
        const from = driftComparedEnv(drift);
        const FROM = from.toUpperCase();
        const TO = env.toUpperCase();
        const diff = drift.diff || null;
        let title;
        let detail;

        if (diff && diff.unknown) {
            title = `${component}: ${TO} may differ from ${FROM}`;
            detail = 'GitHub could not compare the two deployed trees.';
        } else if (diff) {
            const paths = diff.paths || [];
            const more = diff.files - Math.min(paths.length, 3);

            title = `${component}: ${FROM} and ${TO} differ in ${diff.files} file${diff.files === 1 ? '' : 's'}`;
            detail = `${paths.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
        } else {
            const behind = drift.commitCount || drift.untestedCommitCount || 0;

            title = `${component}: ${TO} and ${FROM} have different commits`;
            detail = `${behind} commit${behind === 1 ? '' : 's'} apart in Git history.`;
        }
        if (d.rollback) {
            detail += ` ${TO} rolled back to ${d.version} ${relTime(d.deployedAt)}.`;
        }

        items.push({
            kind: 'files', component, from, to: env, title, detail,
            modal: { env: FROM, behind: drift.commitCount || 0, skipped: drift.untestedCommitCount || 0, sameVersion: !!drift.sameVersion, diff: JSON.stringify(diff), cellEnv: env, component },
        });
    }));

    return items;
}

/** The items a "FE on, BE off" warning can come from: every key a flag links to, whatever increment it is in (the
 *  Environments screen has no increment selector), as the loaded issue when it is loaded (its sub-task keys count),
 *  else as just its key; plus the loaded issues no flag names directly (a flag on one of their sub-tasks). */
function flagLinkedIssues(){
    const loaded = new Map((state.jiraIssues || []).map(issue => [issue.key, issue]));
    const keys = new Set(loaded.keys());

    Object.values(state.flagsMeta || {}).forEach(f => (f.jiraKeys || []).forEach(key => keys.add(key)));

    return [...keys].map(key => loaded.get(key) || { key });
}

/** "FE on, BE off" warnings (issueStatusForEnv().mismatch), one per stage, frontend, backend and flags, with the
 *  items they affect. */
function stageFlagMismatches(){
    const byKey = new Map();
    const issues = flagLinkedIssues();

    ENVIRONMENTS.forEach(env => issues.forEach(issue => {
        const status = issueStatusForEnv(issue, env);

        status.mismatch.forEach(m => {
            const flags = [...new Set(status.results.filter(r => r.component === m.frontend && (r.flagOn || r.flagPartial)).map(r => r.flagKey))].sort();
            const key = [env, m.frontend, m.backend, m.backendGate, flags.join(',')].join('|');

            if (!byKey.has(key)) {
                byKey.set(key, { kind: 'flag', env, frontend: m.frontend, backend: m.backend, backendGate: m.backendGate, flags, issues: [] });
            }
            byKey.get(key).issues.push(issue.key);
        });
    }));

    return [...byKey.values()].map(item => ({
        ...item,
        title: `${item.frontend} shows a change ${item.backend} cannot serve on ${item.env.toUpperCase()}`,
        detail: `${item.flags.join(', ') || 'Its flag'} ${item.flags.length > 1 ? 'are' : 'is'} on for ${item.frontend}, and ${item.backendGate === 'absent' ? `${item.backend} does not have the code yet` : `off for ${item.backend}`}. Affects ${item.issues.join(', ')}.`,
    }));
}

/** Which drift the panel shows: everything, or only QA → PROD ("Compare QA → PROD" in the header). */
let driftScope = '';

/** The "Drift between stages" panel: what differs between stages and the "FE on, BE off" warnings. */
function renderDriftPanel(){
    const box = document.getElementById('driftPanel');

    if (!box) {
        return;
    }

    const all = [...stageDriftItems(), ...stageFlagMismatches()];
    const items = driftScope === 'qa-prod'
        ? all.filter(i => (i.kind === 'files' && i.from === ENVIRONMENT.QA && i.to === ENVIRONMENT.PROD) || (i.kind === 'flag' && i.env === ENVIRONMENT.PROD))
        : all;
    const empty = driftScope === 'qa-prod' ? 'PROD runs the code QA tested, and no flag is on in a frontend whose backend is off there.' : 'Every stage runs the code the stage before it tested.';

    box.innerHTML = DriftPanel({
        count: items.length,
        scope: driftScope === 'qa-prod' ? 'QA → PROD' : '',
        empty,
        info: `How drift is measured: the files of each stage's deployed commit are compared with the stage before it, as git trees; paths a service marks as ignorable (workflows, READMEs) do not count. ${driftNoteTooltip('scope')}`,
        items: items.map(i => (i.kind === 'files'
            ? DriftItem({ kind: 'files', title: i.title, detail: i.detail, tag: `${i.from.toUpperCase()} → ${i.to.toUpperCase()}`, action: DriftDiffButton(i.modal) })
            : DriftItem({ kind: 'flag', title: i.title, detail: i.detail, tag: 'FE on, BE off', action: i.flags.length ? OpenFlagButton({ flag: i.flags[0] }) : '' }))),
    });
    box.onclick = e => {
        const target = e.target && e.target.closest ? e.target : null;
        const diffBtn = target && target.closest('[data-drift-diff]');
        const flagBtn = target && target.closest('[data-open-flag]');

        if (diffBtn) {
            const { driftDiff, ...modal } = diffBtn.dataset;

            openDriftModal(modal);
        } else if (flagBtn) {
            openFlag(flagBtn.dataset.openFlag);
        } else if (target && target.closest('[data-drift-all]')) {
            driftScope = '';
            renderDriftPanel();
        }
    };
}

/** "Compare QA → PROD": the drift panel narrowed to what PROD lacks of QA, scrolled into view. */
function compareQaProd(){
    driftScope = 'qa-prod';
    renderDriftPanel();
    const box = document.getElementById('driftPanel');

    if (box && box.scrollIntoView) {
        box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/** Opens a flag's row in the Feature flags list below and scrolls to it ("Open flag" in the drift panel). */
function openFlag(key){
    openFlagDetails.add(key);
    renderFlags();
    const row = document.querySelector(`.ff-row[data-flag="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key}"]`);

    if (row && row.scrollIntoView) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

/** How many of the newest deployments the Environments screen lists; the rest is in Deployment history. */
const RECENT_DEPLOY_COUNT = 5;

/** The newest deployments on any stage, as a table (Environments screen); "All deployments" opens the history. */
function renderRecentDeploys(){
    const box = document.getElementById('recentDeploys');

    if (!box) {
        return;
    }

    const rows = [...state.deployments]
        .sort((a, b) => new Date(b.deployedAt) - new Date(a.deployedAt))
        .slice(0, RECENT_DEPLOY_COUNT)
        .map(d => {
            const failed = d.status !== 'success';
            const status = failed ? { label: 'Failed', tone: 'problem' } : d.rollback ? { label: 'Rollback', tone: 'problem' } : { label: 'Succeeded', tone: 'ok' };
            const keys = d.relatedIssues || [];

            return {
                title: `${d.component} ${d.version || ''}`.trim(),
                sub: `${d.rollback ? 'rollback ' : ''}by ${d.deployedBy || 'unknown'} · ${relTime(d.deployedAt)}`,
                env: d.environment.toUpperCase(),
                items: keys.length > 3 ? `${keys.slice(0, 3).join(', ')} +${keys.length - 3}` : keys.join(', '),
                status,
                duration: fmtDuration(d.durationMs) || '',
            };
        });

    box.innerHTML = RecentDeploysTable({ rows });
}

/** Modal (native `<dialog>`, built once on first use) for one matrix cell's "Diff to ENV": the file-level result
 *  of the tree comparison first (what the card's marker is based on), then the raw commit history between the
 *  two deployed commits — kept for context only, since its size says nothing about how much code differs. */
function openDriftModal({ env, behind, skipped, sameVersion, diff, cellEnv, component }){
    let dlg = document.getElementById('driftModal');

    if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.id = 'driftModal';
        dlg.className = 'drift-modal';
        // Click on the backdrop (the dialog element itself, outside its content box) closes it.
        dlg.addEventListener('click', e => { if (e.target === dlg) { dlg.close(); } });
        document.body.appendChild(dlg);
    }

    let parsed = null;

    try {
        parsed = diff ? JSON.parse(diff) : null;
    } catch (e) {
        parsed = null;
    }

    const sections = [];

    if (!parsed) {
        // Legacy record (synced before the file comparison existed): nothing to say about files, only Git history.
    } else if (parsed.unknown) {
        sections.push({
            title: `Diff to ${env}`,
            counts: 'Unknown',
            text: driftNoteTooltip('unknown', env),
        });
    } else {
        const ignoredText = parsed.ignored ? ` (${parsed.ignored} more ignored by the component's driftIgnorePaths)` : '';
        const more = parsed.files - (parsed.paths || []).length;

        sections.push({
            title: `Diff to ${env}`,
            counts: `${parsed.files} file${parsed.files === 1 ? '' : 's'} differ${parsed.files === 1 ? 's' : ''}${ignoredText}`,
            text: driftNoteTooltip('files', env),
            paths: parsed.paths || [],
            more: more > 0 ? more : 0,
        });
    }

    const history = [];

    if (Number(behind) > 0) {
        history.push(`${behind} commit(s) on ${env} that ${cellEnv ? String(cellEnv).toUpperCase() : 'this environment'} doesn't have`);
    }
    if (Number(skipped) > 0) {
        history.push(`${skipped} commit(s) ${cellEnv ? `on ${String(cellEnv).toUpperCase()}` : 'here'} that ${env} doesn't have`);
    }
    if (history.length) {
        sections.push({
            title: 'Git history',
            counts: history.join(' · '),
            text: driftNoteTooltip(sameVersion ? 'historySameVersion' : 'history', env),
        });
    }

    sections.push({ title: 'What this does not show', counts: '', text: driftNoteTooltip('scope', env), cls: 'drift-modal-scope' });

    const headTitle = `${cellEnv ? `${String(cellEnv).toUpperCase()} - diff` : 'Diff'} to ${env}`;

    dlg.innerHTML = DriftModalContent({ headTitle, component, sections });
    dlg.showModal();
}

/** One env card: its head and one row per service. Returns the card and its rows, which renderMatrix() aligns across
 *  cards afterwards. `aheadFrontends`: services that are the frontend of an "FE on, BE off" warning on this stage. */
function buildEnvCard(env, components, aheadFrontends = new Set()){
    const card = document.createElement('section');
    const compRows = new Map();

    card.className = `env-card env-card-${env}`;
    card.innerHTML = envCardHeaderHtml(env, components);

    const list = document.createElement('div');

    list.className = 'deployed-content';

    if (!components.length) {
        list.classList.add('deployed-empty');
        const empty = document.createElement('div');
        empty.className = 'rel-time';
        empty.textContent = 'no deployments';
        list.appendChild(empty);
    } else {
        // One row per service even where this stage has no deployment of it — otherwise row N can be a different
        // service in each card, which defeats the row alignment below.
        components.forEach(comp => {
            const row = buildComponentRow(comp, env, aheadFrontends.has(comp));

            list.appendChild(row);
            compRows.set(comp, row);
        });
    }

    card.appendChild(list);

    return { card, compRows };
}

/** Rows are already in the DOM — measure each component's natural row height across every env card and
 *  snap every one of that component's rows to the tallest, so e.g. a PROD row whose note wraps to a second line
 *  pulls its TEST/QA counterparts to the same height. `.comp-row`'s height is a CSS min-height (64px), not a fixed
 *  one, so without this the three env cards drift out of row-for-row alignment the moment any single row outgrows it. */
function equalizeComponentRowHeights(compRowsByComponent){
    compRowsByComponent.forEach(rows => {
        if (rows.length < 2) {
            return;
        }

        const maxHeight = Math.max(...rows.map(row => row.getBoundingClientRect().height));

        rows.forEach(row => { row.style.height = `${maxHeight}px`; });
    });
}

function renderMatrix(){
    const m = document.getElementById('matrix');
    const components = orderedComponents([...new Set(state.deployments.map(d=> d.component))]);
    const compRowsByComponent = new Map(components.map(comp => [comp, []]));
    const mismatches = stageFlagMismatches();

    m.innerHTML = '';

    ENVIRONMENTS.forEach(env => {
        const ahead = new Set(mismatches.filter(x => x.env === env).map(x => x.frontend));
        const { card, compRows } = buildEnvCard(env, components, ahead);

        compRows.forEach((row, comp) => compRowsByComponent.get(comp).push(row));
        m.appendChild(card);
    });

    equalizeComponentRowHeights(compRowsByComponent);
    renderDriftPanel();
    renderRecentDeploys();
}
