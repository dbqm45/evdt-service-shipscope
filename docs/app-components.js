// Presentational components: pure functions that take plain values and return an `html` result. They hold
// markup only — no `state`, no DOM access, no data lookups; every value they show arrives as a parameter, and
// "children"/slots are other components' `html` results. Views (app-product.js, app-technical.js,
// app-release-notes.js, app-insights.js, app-model.js) decide *what* to show; this file decides how it looks,
// so moving to a framework later means rewriting this one file's bodies, not the views' logic.
//
// Loaded after app-core.js (some components read `ICONS`) and before every view. Atoms (Tag, StatusPill, …)
// come first, molecules built from them after, grouped by the view that uses them. Naming: PascalCase, one
// props object per component. Strings go in as plain strings (escaped by `html`); pre-built markup goes in as
// `html` results; fixed developer-authored markup is `raw()` (`ICONS.*` already are, docs/app-icons.js).

/** Joins truthy class names with a space — keeps optional modifiers from leaving stray double spaces. */
function classNames(...parts){
    return parts.filter(Boolean).join(' ');
}

/* ---------- Atoms ---------- */

/** Small label chip. With `icon` (an `ICONS` entry) it becomes the icon-plus-text `.tag-flagged` layout. */
function Tag({ text, cls = '', title = '', icon = null }){
    const titleAttr = title ? html` title="${title}"` : '';

    if (icon) {
        return html`<span class="${classNames('tag', 'tag-flagged', cls)}"${titleAttr}>${icon}<span>${text}</span></span>`;
    }

    return html`<span class="${classNames('tag', cls)}"${titleAttr}>${text}</span>`;
}

function SprintTag({ sprint }){
    return html`<span class="sprint-tag" title="Jira sprint">${sprint}</span>`;
}

/** The suite's state of a status pill class: released = ok, code deployed = progress, partial = waiting, held back by a
 *  dependency = problem, not deployed = neutral. */
const PILL_STATE = Object.freeze({ 'st-released': 'ok', 'st-deployed': 'progress', 'st-partial': 'waiting', 'st-dependency': 'problem', 'st-none': 'neutral' });

/** Environment-status pill ("Released", "Deployed (hidden)", …): the state's icon and its word (rule 3 of the suite's
 *  look), `title` the plain-English tooltip; `alert` (an "FE on, BE off" warning) outlines it in red with a warning
 *  icon. */
function StatusPill({ cls, label, title, alert = false }){
    const icon = STATE_ICONS[PILL_STATE[cls] || 'neutral'];
    return alert
        ? html`<span class="status-pill ${cls} status-pill-alert" title="${title}">${icon}${label}${ICONS.warn}</span>`
        : html`<span class="status-pill ${cls}" title="${title}">${icon}${label}</span>`;
}

function StatusDot({ status }){
    return html`<span class="status-dot status-${status}"></span>`;
}

function ComponentAvatar({ kind }){
    return html`<span class="comp-avatar">${kind}</span>`;
}

function MetaDot(){
    return html`<span class="deploy-meta-dot"></span>`;
}

function MonoText({ text }){
    return html`<span class="mono">${text}</span>`;
}

/** True for an absolute `https://` URL whose host part has no user info: escaping alone would still let
 *  `javascript:…` or `https://github.com@evil.example/` through as a working link. */
function isSafeHttpsUrl(href){
    return typeof href === 'string' && /^https:\/\/[^\s\/?#\\@]+(?:[\/?#][^\s]*)?$/i.test(href);
}

/** Same `<a target=_blank>` everywhere; `stopClick` (data-stop-click, handled in app-main.js: no inline handlers,
 *  for the page's Content-Security-Policy) keeps a click from also triggering the clickable row/card the link sits
 *  in. Without a safe `href` (a Jira key before Jira is connected, or anything but https) the same text, unlinked. */
function ExternalLink({ href, cls = '', stopClick = false, title = '', children }){
    const classAttr = cls ? html` class="${cls}"` : '';
    const titleAttr = title ? html` title="${title}"` : '';
    if (!isSafeHttpsUrl(href)) {
        return html`<span${classAttr}${titleAttr}>${children}</span>`;
    }
    const clickAttr = stopClick ? raw(' data-stop-click') : '';

    return html`<a${classAttr} href="${href}" target="_blank" rel="noopener noreferrer"${clickAttr}${titleAttr}>${children}</a>`;
}

/** A version label that links to its commit/compare range when there is one, else plain text. */
function VersionLink({ version, url = '', stopClick = false }){
    return url ? ExternalLink({ href: url, stopClick, children: version }) : html`${version}`;
}

function IssueBadge({ issueKey, href, stopClick = false }){
    return ExternalLink({ href, cls: 'issue-badge', stopClick, children: issueKey });
}

function ResolvedFlagBadge({ flagKey, on }){
    return html`<span class="resolved-flag-badge ${on ? 'rf-on' : 'rf-off'}">${flagKey}: ${on ? 'ON' : 'OFF'}</span>`;
}

/** Grey pill. `withIcon` adds the cursor glyph used for "Manual" deploys; without it the same look doubles as a
 *  plain component chip. */
function ManualBadge({ text = 'Manual', withIcon = false }){
    return html`<span class="manual-badge">${withIcon ? ICONS.manual : ''}${text}</span>`;
}

function RollbackBadge({ toRef }){
    return html`<span class="rollback-badge" title="moved this environment back to an earlier commit (${toRef})">${ICONS.rewind} rollback</span>`;
}

/** A QA or PROD deploy of a version the stage before (`env`) never had a successful deploy of. */
function SkippedEnvBadge({ env }){
    const name = String(env).toUpperCase();

    return html`<span class="skipped-env-badge" title="This version never had a successful deploy on ${name} before it came here">${ICONS.warn} skipped ${name}</span>`;
}

function RunBadge({ url }){
    return ExternalLink({ href: url, cls: 'run-badge', stopClick: true, title: 'View workflow run', children: ICONS.external });
}

/** `icon` is a ready-made raw() SVG (see `envBadgeIcon()` in app-icons.js). */
function EnvBadge({ env, icon }){
    return html`<span class="env-badge">${icon}${env.toUpperCase()}</span>`;
}

/** "Name" or, when the raw login differs from the shown name, "Name" with the login as its tooltip. */
function AuthorLabel({ name, login = '' }){
    return login && login !== name ? html`<span title="@${login}">${name}</span>` : html`${name}`;
}

function EmptyState({ message, panel = false }){
    return html`<div class="${classNames('empty', panel && 'panel')}">${message}</div>`;
}

/** Infinite-scroll marker observed by the lazy-pagination code. */
function LoadMoreSentinel({ id }){
    return html`<div class="load-more-sentinel" id="${id}">Loading more…</div>`;
}

/** "<n> item(s)" counter used above the Product view and Release Notes lists. */
function ItemCount({ count }){
    return html`<span class="pv-count-num">${count}</span> item${count === 1 ? '' : 's'}`;
}

/** Joins the pieces of a .deploy-meta line (time / author / duration / "N deploys" toggle, ...) with a
 *  `.deploy-meta-dot` separator instead of a plain "·" character — falsy parts are dropped first so a
 *  missing duration doesn't leave a dangling dot. Each part is an `html` result (kept as-is) or a plain
 *  string (escaped), so a raw author name can be passed straight in. */
function joinMeta(parts){
    return html`${parts.filter(Boolean).map((p, i) => (i === 0 ? p : html`${MetaDot()}${p}`))}`;
}

/* ---------- Product view ---------- */

/** "Current PI" snapshot card: name, an on-prod progress fill and the item counts. */
function PiCard({ name, isCurrent, total, onProd, onProdPct }){
    return html`
    <div class="pv-pi-card">
      <div class="pv-pi-top">
        <span class="pv-pi-name">${name || '—'}</span>
        ${isCurrent ? html`<span class="pv-pi-current-tag">current PI</span>` : ''}
      </div>
      <div class="pv-pi-bar">
        ${onProd ? html`<div class="pv-pi-bar-seg" style="width:${onProdPct}%"></div>` : ''}
      </div>
      <div class="pv-pi-meta"><span><b>${total}</b> item${total === 1 ? '' : 's'}</span>${MetaDot()}<span><b>${onProd}/${total}</b> on prod</span></div>
    </div>`;
}

function StatusTile({ tileKey, label, color, value, percent }){
    return html`
      <div class="pv-tile" data-tile-key="${tileKey}">
        <div class="pv-tile-top"><span class="pv-tile-swatch" style="background:${color}"></span><span class="pv-tile-label">${label}</span></div>
        <div class="pv-tile-bottom"><span class="pv-tile-value">${value}</span><span class="pv-tile-total">${percent}% of items</span></div>
      </div>`;
}

/** One deployed/flag cell in the per-component breakdown table. */
function DotCell({ yes, yesLabel, noLabel }){
    return html`<td>${yes
        ? html`<span class="dot-yes">●</span> ${yesLabel}`
        : html`<span class="dot-no">○</span> <span class="muted-label">${noLabel}</span>`}</td>`;
}

/** `envs` is `[{ deployed, flagOn }]` in TEST, QA, PROD order. */
function BreakdownRow({ component, flagKey, envs }){
    return html`<tr>
              <td><b>${component}</b></td>
              <td class="mono">${flagKey}</td>
              ${envs.map(e => html`${DotCell({ yes: e.deployed, yesLabel: 'deployed', noLabel: 'not found' })}${DotCell({ yes: e.flagOn, yesLabel: 'ON', noLabel: e.flagPartial ? 'PARTIAL' : 'OFF' })}`)}
            </tr>`;
}

/** Expanded per-component code/flag breakdown under an open issue row. `rows` are `BreakdownRow` props;
 *  with none, `noFlagReason` explains why instead. `dependency` is `{ note }` or null; `uncertain` = why the status
 *  is not certain, one plain sentence per service (doubtText()); `mismatch` = "FE on, BE off" warnings (mismatchText()),
 *  each already prefixed with its environment. */
function IssueBreakdown({ issueKey, rows, noFlagReason, dependency = null, uncertain = [], mismatch = [] }){
    return html`<div class="breakdown">
        ${rows.length ? html`
        <table class="breakdown-table">
          <thead><tr><th>Component</th><th>Flag</th><th>TEST code</th><th>TEST flag</th><th>QA code</th><th>QA flag</th><th>PROD code</th><th>PROD flag</th></tr></thead>
          <tbody>
          ${rows.map(BreakdownRow)}
          </tbody>
        </table>
        <div class="breakdown-hint">"Not found" means no successful deployment of that component carried a commit referencing ${issueKey} yet.</div>
        ` : html`<div class="breakdown-row" style="justify-content:flex-start;">No flag linked to ${issueKey} — ${noFlagReason}</div>`}
        ${mismatch.length ? html`<div class="breakdown-row breakdown-alert"><span>${ICONS.warn} Frontend on, backend off</span><span>${mismatch.join('; ')}</span></div>` : ''}
        ${uncertain.length ? html`<div class="breakdown-row"><span>Not sure</span><span>${uncertain.join('; ')} (Settings)</span></div>` : ''}
        ${dependency ? html`<div class="breakdown-row"><span>Blocking dependency</span><span style="color:var(--blocked)">${dependency.note}</span></div>` : ''}
    </div>`;
}

/** One env column of a work-item row: status pill plus the relative date (or dependency note) under it. */
function StatusCell({ pill, dateText }){
    return html`
      <div>
        ${pill}
        <div class="status-date">${dateText}</div>
      </div>`;
}

/** A work-item row. `badges` = the tags after type/key; `cells` = three `StatusCell` results (TEST/QA/PROD);
 *  `title` empty = the Jira title isn't available; `breakdown` = open-row details or ''. */
function IssueRow({ rowClass, issueKey, href, title, type, badges, cells, breakdown = '' }){
    const titleHtml = title
        ? html`${title}`
        : html`<span style="color:var(--nd-fg-4); font-style:italic; font-weight:400;">title unavailable (Jira access pending)</span>`;

    return html`
    <div class="wi-row ${rowClass}" data-key="${issueKey}">
      <div>
        ${ExternalLink({ href, cls: 'wi-title wi-child-title', stopClick: true, children: titleHtml })}
        <div class="wi-child-meta">
          <span class="wi-type">${type}</span>
          ${Tag({ text: issueKey, cls: 'mono' })}
          ${badges}
        </div>
      </div>
      ${cells}
    </div>
    ${breakdown}
    `;
}

function EpicChevron({ hasChildren, collapsed }){
    return hasChildren
        ? html`<span class="wi-epic-chevron${collapsed ? '' : ' open'}">${ICONS.chevron}</span>`
        : html`<span class="wi-epic-chevron-empty" title="No linked work items">–</span>`;
}

/** "N/M released to prod" bar. `progress` = `{ released, code, total }`, or null for an empty placeholder. */
function EpicProgress({ progress }){
    if (!progress) {
        return html`<div class="wi-epic-progress"></div>`;
    }

    const { released, code, total } = progress;

    return html`
      <div class="wi-epic-progress${released > 0 && released < total ? ' wi-epic-partial' : ''}">
        <div class="wi-epic-bar" title="${code} deployed, ${released} released, ${total - released - code} other"><div class="wi-epic-bar-fill wi-epic-bar-code" style="width:${((released + code) / total * 100).toFixed(1)}%"></div><div class="wi-epic-bar-fill wi-epic-bar-released" style="width:${(released / total * 100).toFixed(1)}%"></div></div>
        <div class="wi-epic-progress-label"><b>${released}/${total}</b> released to prod</div>
      </div>`;
}

/** An Epic section header. `badges` = the tags after type/key; `progress` as in `EpicProgress`. */
function EpicHeader({ epicKey, href, title, hasChildren, collapsed, badges, progress }){
    return html`
    <div class="wi-row wi-epic-row${hasChildren ? '' : ' wi-epic-row-empty'}" data-epic-key="${epicKey}">
      <div class="wi-epic-cell">
        ${EpicChevron({ hasChildren, collapsed })}
        <div class="wi-epic-stack">
          ${ExternalLink({ href, cls: 'wi-title wi-epic-title', stopClick: true, children: title })}
          <div class="wi-epic-badges">
            <span class="wi-type">Epic</span>
            ${Tag({ text: epicKey, cls: 'mono' })}
            ${badges}
          </div>
        </div>
      </div>
      ${EpicProgress({ progress })}
    </div>`;
}

function UngroupedLabelRow(){
    return html`<div class="wi-ungrouped-label-row">Ungrouped</div>`;
}

/* ---------- Technical view: matrix ---------- */

/** The head of one env card: the stage's chip (`env-chip-<env>`), its name, `lastDeploy` and the service count. */
function EnvCardHeader({ env, lastDeploy, serviceCount }){
    const name = env === ENVIRONMENT.TEST ? env : env.toUpperCase();

    return html`
      <div class="env-head">
        <span class="env-chip env-chip-${env}" aria-hidden="true">${env.toUpperCase()}</span>
        <span class="env-head-text"><span class="env-name">${name}</span><span class="env-last">${lastDeploy}</span></span>
        <span class="env-count">${serviceCount} service${serviceCount === 1 ? '' : 's'}</span>
      </div>`;
}

function FlagsNotTrackedIcon(){
    return html`<span class="flags-not-tracked-icon" title="Feature flags for this service aren't tracked in the Feature flags list below yet — check with the owning team directly.">${ICONS.flag}</span>`;
}

/** One state of the suite (`tone`: ok / progress / waiting / problem / neutral) as a `dis-pill` with its icon. */
function StagePill({ label, tone, title = '' }){
    const titleAttr = title ? html` title="${title}"` : '';

    return html`<span class="dis-pill dis-pill--${tone}"${titleAttr}>${STATE_ICONS[tone] || STATE_ICONS.neutral}${label}</span>`;
}

/** A service's row in an env card: name (tooltip `description`), version (a `VersionLink` or ''), `note` and `pill`. */
function ServiceRowContent({ name, description = '', flagsNotTracked = false, version, note = '', pill }){
    const titleAttr = description ? html` title="${description}"` : '';

    return html`
        <div class="comp-main">
          <div class="comp-name"${titleAttr}><span class="comp-name-text">${name}</span>${flagsNotTracked ? FlagsNotTrackedIcon() : ''}</div>
          <div class="comp-version">${version}${version && note ? ' · ' : ''}${note}</div>
        </div>
        ${pill}`;
}

/** The "Drift between stages" panel. `items` are `DriftItem`s; `scope` names a narrowed view ("QA → PROD"); `info`
 *  is how drift is measured (the head's tooltip). */
function DriftPanel({ count, scope = '', empty, info = '', items }){
    return html`
      <div class="dis-frame__head drift-head">
        <h2 class="dis-frame__title">${ICONS.sparkle}<span>Drift between stages${scope ? html` <span class="drift-scope">${scope}</span>` : ''}</span><span class="drift-count">${count}</span></h2>
        <span class="drift-head-side">${scope ? html`<button type="button" class="dis-btn dis-btn--sm dis-btn--ghost" data-drift-all>Show all stages</button>` : ''}${info ? InfoTip({ text: info }) : ''}</span>
      </div>
      <div class="dis-card drift-list">${items.length ? items : html`<p class="drift-empty">${empty}</p>`}</div>`;
}

/** One drift item: `kind` 'files' (code differs) or 'flag' ("FE on, BE off"), a tag naming it and its button. */
function DriftItem({ kind, title, detail, tag, action }){
    return html`
      <div class="dis-attn drift-item drift-item-${kind}">
        <span class="${classNames('dis-attn__icon', kind === 'files' ? 'dis-attn__icon--waiting' : 'dis-attn__icon--problem')}">${kind === 'files' ? ICONS.file : ICONS.toggle}</span>
        <div class="dis-attn__text"><div class="dis-attn__title">${title}</div><div class="dis-attn__note">${detail}</div></div>
        <span class="${classNames('dis-tag', kind === 'files' ? 'drift-tag-waiting' : 'drift-tag-problem')}">${tag}</span>
        ${action}
      </div>`;
}

/** "Show diff": its `data-*` is exactly what openDriftModal() takes (read back with the dataset). */
function DriftDiffButton({ env, behind, skipped, sameVersion, diff, cellEnv, component }){
    return html`<button type="button" class="dis-btn dis-btn--sm" data-drift-diff data-env="${env}" data-behind="${behind}" data-skipped="${skipped}" data-same-version="${sameVersion ? '1' : ''}" data-diff="${diff}" data-cell-env="${cellEnv}" data-component="${component}">Show diff</button>`;
}

function OpenFlagButton({ flag }){
    return html`<button type="button" class="dis-btn dis-btn--sm" data-open-flag="${flag}">Open flag</button>`;
}

/** The newest deployments (Environments screen). `rows`: `{ title, sub, env, items, status: { label, tone }, duration }`. */
function RecentDeploysTable({ rows }){
    return html`
      <div class="dis-frame__head"><h2 class="dis-frame__title">Recent deployments</h2><a class="recent-all" href="#history">All deployments ›</a></div>
      ${rows.length ? html`<div class="dis-scroll"><table class="dis-table recent-table">
        <thead><tr><th scope="col">Deployment</th><th scope="col">Environment</th><th scope="col">Items</th><th scope="col">Status</th><th scope="col" class="num">Duration</th></tr></thead>
        <tbody>${rows.map(r => html`<tr>
          <td><div class="recent-title">${r.title}</div><div class="recent-sub">${r.sub}</div></td>
          <td>${r.env}</td>
          <td class="dis-mono">${r.items}</td>
          <td>${StagePill({ label: r.status.label, tone: r.status.tone })}</td>
          <td class="num">${r.duration}</td>
        </tr>`)}</tbody>
      </table></div>` : html`<div class="dis-card"><p class="drift-empty">No deployments yet.</p></div>`}`;
}

/** Plain `.drift-note` line (Flags panel): "possibly stale", "diverges from build default". */
function DriftNote({ text, title = '' }){
    const titleAttr = title ? html` title="${title}"` : '';

    return html`<div class="drift-note"${titleAttr}>${text}</div>`;
}

/** One section of the drift modal. `paths` are the first differing files; `more` how many were cut off. */
function DriftModalSection({ title, counts = '', paths = [], more = 0, text, cls = '' }){
    return html`<section class="${classNames('drift-modal-section', cls)}"><h4>${title}</h4>${counts ? html`<p class="drift-modal-counts">${counts}</p>` : ''}${paths.length ? html`<ul class="drift-modal-paths">${paths.map(p => html`<li>${p}</li>`)}${more ? html`<li>… and ${more} more</li>` : ''}</ul>` : ''}<p class="drift-modal-text">${text}</p></section>`;
}

/** `sections` are `DriftModalSection` props. */
function DriftModalContent({ headTitle, component = '', sections }){
    return html`
        <div class="drift-modal-head"><h3>${ICONS.warn} <span>${headTitle}${component ? html` <span class="drift-modal-service">${component}</span>` : ''}</span></h3><button type="button" class="drift-modal-close" aria-label="Close" data-close-dialog>×</button></div>
        ${sections.map(DriftModalSection)}`;
}

/** Label + effective value of a flag (Feature flags list). `kind`: 'on' | 'off' | 'missing'. */
function FlagStateText({ kind, title = '', cls = '' }){
    const text = kind === 'on' ? 'ON' : kind === 'off' ? 'OFF' : '—';
    const stateCls = kind === 'on' ? 'flag-on-text' : kind === 'off' ? 'flag-off-text' : 'flag-missing-text';
    const titleAttr = title ? html` title="${title}"` : '';

    return html`<span class="${classNames('flag-row-state', stateCls, cls)}"${titleAttr}>${text}</span>`;
}

function InfoTip({ text }){
    return html`<span class="info-tip" title="${text}">${ICONS.info}</span>`;
}

/* ---------- Technical view: deployment history ---------- */

function DayHead({ label }){
    return html`<div class="dh-day-head">${label}</div>`;
}

/** Ticket + flag-flip chips of a deploy card. `flagBadges` = `{ flagKey: on }`. '' when there's nothing. */
function DeployChips({ issues, flagBadges }){
    const issueChips = issues.map(i => IssueBadge({ issueKey: i.key, href: i.href, stopClick: true }));
    const flagChips = Object.entries(flagBadges).map(([k, v]) => ResolvedFlagBadge({ flagKey: k, on: !!v }));

    if (!issueChips.length && !flagChips.length) {
        return '';
    }

    return html`<div class="deploy-chips">${issueChips}${flagChips}</div>`;
}

/** Shared card frame: `left` / `right` header halves, a `meta` line, optional `extra` block and `chips`. */
function DeployCard({ left, right, meta, extra = '', chips = '' }){
    return html`
    <div class="deploy-item">
      <div class="deploy-top">
        <div class="deploy-left">${left}</div>
        <div class="deploy-right">${right}</div>
      </div>
      <div class="deploy-meta">${meta}</div>
      ${extra}
      ${chips}
    </div>`;
}

/** Left half of a deploy card's header: avatar, status dot, service, arrow, version. */
function DeployCardTitle({ kind, status, component, version }){
    return html`
          ${ComponentAvatar({ kind })}
          ${StatusDot({ status })}
          <span class="deploy-comp">${component}</span>
          <span class="version-arrow">${ICONS.arrowRight}</span>
          <span class="version">${version}</span>`;
}

function DeployGroupToggle({ groupKey, count, open }){
    return html`<button type="button" class="deploy-group-toggle${open ? ' open' : ''}" data-group-key="${groupKey}">${count} deploys ${ICONS.chevronDown}</button>`;
}

/** One run inside an expanded grouped-deploy card. */
function DeployGroupItem({ status, timeText, durationText = '', manual = false, runUrl = '' }){
    return html`
        <div class="deploy-group-item">
          ${StatusDot({ status })}${timeText}
          ${durationText ? html`· ${durationText}` : ''}
          ${manual ? ManualBadge({}) : ''}
          ${runUrl ? RunBadge({ url: runUrl }) : ''}
        </div>`;
}

function DeployGroupList({ items }){
    return html`<div class="deploy-group-list">${items.map(DeployGroupItem)}</div>`;
}

/** "New flag" event card in the timeline. */
function FlagAddedCard({ name, timeText, components }){
    return html`
    <div class="flag-added-item">
      <div class="deploy-top">
        <div class="deploy-left">
          <span class="flag-event-icon">${ICONS.flag}</span>
          <span class="flag-new-name">${name}</span>
          <span class="flag-new-pill">New flag</span>
        </div>
      </div>
      <div class="deploy-meta">${joinMeta([
          MonoText({ text: timeText }),
          'first discovered — no earlier state for this flag exists',
      ])}</div>
      ${components.length ? html`<div class="deploy-chips">${components.map(c => ManualBadge({ text: c }))}</div>` : ''}
    </div>`;
}

/* ---------- Technical view: flags panel ---------- */

/** One label/value line inside a flag's Details drawer; `value` is an already-built `html` fragment. */
function flagDetailLine(label, value){
    return html`<div class="ff-detail"><span>${label}</span><div class="ff-detail-value">${value}</div></div>`;
}

/** Grey "nothing here" pill used in the Details drawer (same look as the Manual badge). */
function flagNoneBadge(text){
    return html`<span class="ff-none">${text}</span>`;
}

function FlagsColumnHeader({ labels }){
    return html`<div class="ff-cols"><span>Flag</span>${labels.map(l => html`<span>${l}</span>`)}</div>`;
}

function BlastRadiusWarning({ keys }){
    return html`<div class="blast-radius-warning">⚠ shares this flag with unfinished work (${keys.join(', ')}) — enabling it releases those too</div>`;
}

/** The Details drawer body. `issues` = `[{ key, href }]`, `components` = names, `added` = a formatted date or ''. */
function FlagDetails({ description, issues, components, added }){
    return html`
        ${description ? html`<span class="ff-desc">${description}</span>` : html`<span class="ff-desc ff-desc--empty">No description provided</span>`}
        ${flagDetailLine('Issue', issues.length
            ? issues.map(i => IssueBadge({ issueKey: i.key, href: i.href }))
            : flagNoneBadge('Not linked'))}
        ${flagDetailLine('Components', components.length
            ? html`<span class="ff-text">${components.join(', ')}</span>`
            : flagNoneBadge('Not used in any component'))}
        ${flagDetailLine('Added', added ? html`<span class="ff-text">${added}</span>` : flagNoneBadge('—'))}`;
}

/** One flag row: name + type + Details toggle + warning `notes`, the per-env `states`, and the `details` drawer. */
function FlagRow({ name, typeLabel, open, notes, states, details }){
    return html`
    <div class="ff-row" data-flag="${name}">
      <div class="ff-name-stack">
        <span class="ff-name" title="${name}">${name}</span>
        <div class="ff-meta">
          <span>${typeLabel}</span>
          ${MetaDot()}
          <button type="button" class="deploy-group-toggle${open ? ' open' : ''}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} details for ${name}">Details ${ICONS.chevronDown}</button>
        </div>
        ${notes}
      </div>
      ${states}
      <div class="ff-details" ${open ? '' : 'hidden'}>${details}
      </div>
    </div>`;
}

/* ---------- Delivery summary ---------- */

/** A sprint in the left-hand list: the day/month it last reached PROD, its name, a "current" mark and the counts
 *  line. `sprintKey` identifies it for the click (`data-sprint-key`, read by app-release-notes.js). */
function DeliverySprintCard({ sprintKey, day, month, title, isCurrent, countsText, active }){
    return html`
        <button type="button" class="${classNames('dn-sprint', active && 'active')}" data-sprint-key="${sprintKey}" aria-pressed="${active ? 'true' : 'false'}">
          <span class="dn-sprint-date"><b>${day}</b><span>${month}</span></span>
          <span class="dn-sprint-text">
            <span class="dn-sprint-title">${title}${isCurrent ? html`<span class="dn-current">current</span>` : ''}</span>
            <span class="dn-sprint-counts">${countsText}</span>
          </span>
        </button>`;
}

/** The sprint list of one increment: its label (with "current"), the feature/bug totals, the cards. */
function DeliverySprintGroup({ label, isCurrent, features, bugs, cards }){
    return html`
        <div class="dn-group">
          <div class="dn-group-head">
            <span>${label}${isCurrent ? ' · current' : ''}</span>
            <span><b>${features}</b> feature${features === 1 ? '' : 's'} · <b>${bugs}</b> bug${bugs === 1 ? '' : 's'}</span>
          </div>
          ${cards}
        </div>`;
}

/** One figure of the sprint panel; `tone` colours the number (`released`, `code`, or none). */
function DeliveryStat({ value, label, tone = '' }){
    return html`<div class="dn-stat"><span class="${classNames('dn-stat-value', tone && `dn-tone-${tone}`)}">${value}</span><span class="dn-stat-label">${label}</span></div>`;
}

/** A shipped item: linked title, the intent's Problem (`description`), type and key tags, folded `tasks` keys; on the
 *  right its PROD `pill` and first-prod date. */
function DeliveryItem({ href, title, type, issueKey, pill, dateText = '', description = '', tasks = [] }){
    return html`
            <div class="dn-item">
              <div class="dn-item-main">
                ${ExternalLink({ href, cls: 'dn-item-title', children: title })}
                ${description ? html`<p class="dn-item-desc">${description}</p>` : ''}
                <div class="dn-item-tags">${Tag({ text: type, cls: 'dn-type' })}${Tag({ text: issueKey, cls: 'mono' })}</div>
                ${tasks.length ? html`<div class="dn-item-tasks"><span class="dn-item-tasks-label">Tasks</span>${tasks.map(k => Tag({ text: k, cls: 'mono' }))}</div>` : ''}
              </div>
              <div class="dn-item-side">${pill}${dateText ? html`<span class="dn-item-date">on prod ${dateText}</span>` : ''}</div>
            </div>`;
}

/** "Features & improvements" / "Bug fixes": a coloured mark (`tone`: `feature` or `bug`), the count, the items. */
function DeliverySection({ label, tone, items }){
    return html`
          <div class="dn-section">
            <div class="dn-section-head"><span class="dn-mark dn-mark-${tone}"></span>${label}<span class="dn-section-count">${items.length}</span></div>
            ${items}
          </div>`;
}

/** The selected sprint: PROD badge, when it last reached PROD, its name, Copy as Markdown, figures, sections. */
function DeliverySprintPanel({ note, title, stats, sections }){
    return html`
        <div class="dn-panel">
          <div class="dn-panel-head">
            <div class="dn-panel-heading">
              <div class="dn-panel-meta"><span class="dn-prod">${barsIcon(3)}PROD</span><span class="mono">${note}</span></div>
              <h2 class="dn-panel-title">${title}</h2>
            </div>
            <button type="button" class="dn-copy" data-copy-notes>${ICONS.copy}<span>Copy as Markdown</span></button>
          </div>
          <div class="dn-stats">${stats}</div>
          ${sections}
        </div>`;
}

/** The two columns: sprint list and the selected sprint's panel. */
function DeliveryLayout({ groups, panel }){
    return html`<div class="dn-layout"><div class="dn-sprints">${groups}</div>${panel}</div>`;
}

/* ---------- Insights charts ---------- */

/** `items` = `[{ cls, label }]` (swatch class + text). */
function ChartLegend({ items }){
    return html`<div class="chart-legend">${items.map(s => html`<span><span class="chart-legend-swatch ${s.cls}"></span>${s.label}</span>`)}</div>`;
}

function BarSegment({ cls, widthPct, title }){
    return html`<div class="bar-segment ${cls}" style="width:${widthPct.toFixed(1)}%" title="${title}"></div>`;
}

/** Horizontal bar row: label, a track holding `segments`, and the value text on the right. */
function BarRow({ label, valueText, segments }){
    return html`
        <div class="bar-row">
          <div class="bar-row-label" title="${label}">${label}</div>
          <div class="bar-track">${segments}</div>
          <div class="bar-row-count">${valueText}</div>
        </div>`;
}

/** `bars` = `[{ cls, height, title }]` (height in px). */
function ColumnChartColumn({ label, bars }){
    return html`
      <div class="col-chart-col">
        <div class="col-chart-bars">
          ${bars.map(b => html`<div class="col-bar ${b.cls}" style="height:${b.height}px" title="${b.title}"></div>`)}
        </div>
        <div class="col-chart-label">${label}</div>
      </div>`;
}

function ColumnChart({ columns }){
    return html`<div class="col-chart">${columns}</div>`;
}

/* ---------- Release plan (G1.3) ---------- */

/** One work item of a release line: key (linked when Jira is), title, type and its PROD pill. */
function ReleasePlanItem({ itemKey, href, title, type, pill }){
    return html`<li class="rp-item">
        ${ExternalLink({ href, cls: 'rp-key mono', children: itemKey })}
        <span class="rp-title">${title}</span>
        ${type ? Tag({ text: type, cls: 'tag-type' }) : ''}
        <span class="rp-pill">${pill}</span>
    </li>`;
}

/** A line R1…Rn: its name, "N/M on PROD", "R1 released" once every item is with users, then its items. */
function ReleaseLineCard({ id, name, isMvp, released, onProdCount, total, items }){
    return html`<section class="${classNames('rp-line', released && 'rp-line-released')}">
        <div class="rp-line-head">
            <span class="rp-line-id">${id}</span>
            ${name ? html`<span class="rp-line-name">${name}</span>` : ''}
            ${isMvp && !/^mvp$/i.test(name || '') ? Tag({ text: 'MVP', cls: 'tag-mvp', title: 'The first line: the smallest release that reaches the outcome' }) : ''}
            <span class="rp-line-count">${onProdCount}/${total} on PROD</span>
            ${released ? Tag({ text: `${id} released`, cls: 'tag-released', title: 'Every item of this line is with users on PROD' }) : ''}
        </div>
        <ul class="rp-items">${items}</ul>
    </section>`;
}

/** One flag against its plan: PROD rollout, stage and days in it, what comes next, and the remove-by date. */
function ReleasePlanFlag({ flagKey, rolloutText, stageText, progressText, owner, removeByText, overdue }){
    return html`<li class="${classNames('rp-flag', overdue && 'flag-overdue')}">
        <span class="rp-flag-key mono">${flagKey}</span>
        <span class="rp-flag-rollout">${rolloutText}</span>
        <span class="rp-flag-stage">${stageText}</span>
        ${progressText ? html`<span class="rp-flag-progress">${progressText}</span>` : ''}
        ${owner ? html`<span class="rp-flag-owner">${owner}</span>` : ''}
        ${removeByText ? html`<span class="${classNames('rp-flag-remove', overdue && 'rp-flag-remove-overdue')}">${overdue ? ICONS.warn : ''}${removeByText}</span>` : ''}
    </li>`;
}

/** A group of lines (an Epic in Jira mode, a change in repo mode) with its flags. */
function ReleasePlanGroup({ title, groupKey, outcome, mvpReleased, lines, flags, problems = [] }){
    return html`<section class="panel rp-group">
        <div class="rp-group-head">
            <h2>${title}</h2>
            ${groupKey && groupKey !== title ? html`<span class="mono rp-group-key">${groupKey}</span>` : ''}
            ${mvpReleased ? Tag({ text: 'MVP with users', cls: 'tag-released' }) : ''}
        </div>
        ${outcome ? html`<p class="rp-outcome">${outcome}</p>` : ''}
        ${problems.length ? html`<ul class="rp-problems" title="tf checks the plan when it is written (decision_record.py check); ShipScope only shows what is off">${problems.map(p => html`<li>${ICONS.warn}${p}</li>`)}</ul>` : ''}
        <div class="rp-lines">${lines}</div>
        ${flags.length ? html`<div class="rp-flags"><h3>Flags</h3><ul>${flags}</ul></div>` : ''}
    </section>`;
}
