// The pages a browser sees around signing in (S3c of the suite's redesign, the canvas board "SoftLogowanie"): the
// sign-in page (/auth/login, with the suite's identity service set up) and the page a failed sign-in answers to a
// browser instead of JSON. Server-rendered, no script, every interpolated value escaped; styles from /ui/style.css
// (the suite's tokens, components and Inter) and /ui/auth.css, which the invitation page shares.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

// The suite's applications in the order the canvas shows them; only those whose mark the pinned copy has (D3).
const MARK_ORDER = ['di-release', 'di-release-control', 'di-definition', 'di-decision', 'di-quality', 'di-channels', 'di-admin', 'sprintdeck'];
const CURRENT_MARK = 'di-release';

const ICONS = {
    arrow: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    github: '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    problem: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5M12 16v.01"/></svg>',
};

/** The page around a sign-in card: the DI Release tile (D2), the title and lead, the card, then `after`. */
function authPage({ title, heading, lead, card, after = '' }) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="icon" type="image/svg+xml" href="/ui/favicon.svg">
<link rel="stylesheet" href="/ui/style.css">
<link rel="stylesheet" href="/ui/auth.css">
</head>
<body class="dis-app auth-page">
<main class="auth">
<span class="dis-mark-tile dis-mark-tile--lg auth-tile" aria-hidden="true"><img src="/ui/design/marks/di-release.svg" alt=""></span>
<h1 class="dis-h1 auth-title">${escape(heading)}</h1>
<p class="dis-lead auth-lead">${lead}</p>
<section class="dis-card auth-card">${card}</section>
${after}
</main>
</body>
</html>
`;
}

/**
 * The sign-in page (D1, D4): the suite's identity service first, GitHub as the other way in. No Atlassian button
 * (Atlassian only connects Jira) and no organization in the lead (it is not known before signing in).
 *
 * @param {{ suiteUrl: string, githubUrl: string, marks?: Iterable<string> }} input addresses with any returnTo already in them;
 *   `marks` the suite's application ids whose mark /ui/mark-<id>.svg serves
 * @returns {string} the HTML document
 */
function renderSignInPage({ suiteUrl, githubUrl, marks = [] }) {
    const have = new Set(marks);
    const row = MARK_ORDER.filter((id) => have.has(id)).map((id) => `<span class="dis-mark-tile auth-app${id === CURRENT_MARK ? ' auth-app--current' : ''}"><img src="/ui/mark-${escape(id)}.svg" alt=""></span>`).join('');
    return authPage({
        title: 'DI Release — Sign in',
        heading: 'Sign in to Delivery Intelligence',
        lead: 'Continue to <strong>DI Release</strong>',
        card: `<a class="dis-btn dis-btn--primary auth-primary" href="${escape(suiteUrl)}">Continue with work account ${ICONS.arrow}</a>
<div class="auth-or"><span>or</span></div>
<a class="dis-btn auth-alt" href="${escape(githubUrl)}">${ICONS.github} GitHub</a>
<p class="auth-note">${ICONS.lock}<span>One sign-in for every app your organization gives you. Delivery Intelligence never stores passwords.</span></p>`,
        after: `${row ? `<div class="auth-apps" aria-hidden="true">${row}</div>` : ''}
<p class="auth-foot">No access yet? Ask your organization admin.</p>`,
    });
}

/**
 * What a browser gets when signing in fails: the reason and a way to start again.
 *
 * @param {{ message: string, retryUrl: string }} input the message is one of the routes' fixed phrases
 * @returns {string} the HTML document
 */
function renderSignInError({ message, retryUrl }) {
    return authPage({
        title: 'DI Release — Sign-in failed',
        heading: 'Sign-in did not work',
        lead: 'Nothing was changed. You can start again.',
        card: `<p class="auth-problem" role="alert">${ICONS.problem}<span>${escape(message)}</span></p>
<a class="dis-btn dis-btn--primary auth-primary" href="${escape(retryUrl)}">Try again ${ICONS.arrow}</a>`,
        after: '<p class="auth-foot">Still stuck? Ask your organization admin.</p>',
    });
}

/**
 * Whether the request comes from a browser page (it accepts HTML), so a refusal is a page rather than JSON.
 *
 * @param {{ headers: Record<string, string|undefined> }} request
 * @returns {boolean}
 */
function wantsHtml(request) {
    return /\btext\/html\b/.test(String(request.headers.accept || ''));
}

module.exports = { renderSignInPage, renderSignInError, wantsHtml, MARK_ORDER };
