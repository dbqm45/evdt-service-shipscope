// The page an invitation link opens (GET /invitations/<token> from a browser): who invites you, as what, and a
// button to join. It reads the same URL as JSON and accepts with POST <url>/accept; the server checks everything.
// Plain DOM text only (textContent), never markup: the workspace name is someone else's input.

/**
 * What to show for an invitation preview ({ tenant, role, status, alreadyMember }): the page's title, the workspace's
 * name with a pill (the role, or why the link no longer works), the text, and which button.
 *
 * @param {{ tenant: { id: string, name: string }, role: string, status: string, alreadyMember: boolean }} preview
 * @returns {{ title: string, name: string, pill: { label: string, tone: string }, text: string, accept: boolean, open: string|null }}
 */
function invitationView(preview){
    const name = preview.tenant.name;
    if (preview.alreadyMember) {
        return { title: 'You are already a member', name, pill: { label: 'Already a member', tone: 'ok' }, text: `You are already a member of ${name}.`, accept: false, open: `/t/${preview.tenant.id}/` };
    }
    const gone = {
        accepted: ['Used', 'This invitation has already been used.'],
        revoked: ['Withdrawn', 'This invitation was withdrawn.'],
        expired: ['Expired', 'This invitation has expired.'],
    }[preview.status];
    if (gone) {
        return { title: 'This link no longer works', name, pill: { label: gone[0], tone: 'waiting' }, text: `${gone[1]} Ask an admin of ${name} for a new link.`, accept: false, open: null };
    }
    const admin = preview.role === 'admin';
    const role = admin ? 'an admin (you can change its settings)' : 'a member (you see everything; admins change settings)';
    return { title: 'You are invited', name, pill: { label: admin ? 'Admin' : 'Member', tone: 'neutral' }, text: `You are invited to join ${name} on DI Release as ${role}.`, accept: true, open: null };
}

/** What to show when the link is not an invitation (404). */
const INVALID_VIEW = Object.freeze({
    title: 'Invitation not found', name: '', pill: { label: 'Not valid', tone: 'problem' },
    text: 'This invitation link is not valid. Check that you copied all of it.', accept: false, open: null,
});

async function initInvite(){
    const el = (id) => document.getElementById(id);
    const showError = (message) => {
        el('inviteError').textContent = message;
        el('inviteError').hidden = false;
    };
    const show = (view) => {
        el('inviteTitle').textContent = view.title;
        el('inviteName').textContent = view.name;
        el('inviteName').hidden = !view.name;
        el('inviteRole').textContent = view.pill.label;
        el('inviteRole').className = `dis-pill dis-pill--${view.pill.tone}`;
        el('inviteRole').hidden = false;
        el('inviteText').textContent = view.text;
        el('inviteActions').hidden = !view.accept && !view.open;
        el('inviteAccept').hidden = !view.accept;
        if (view.open) {
            el('inviteOpen').href = view.open;
            el('inviteOpen').hidden = false;
        }
        document.title = `DI Release — ${view.title}`;
    };
    const res = await fetch(location.pathname, { credentials: 'same-origin', headers: { accept: 'application/json' } }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok) {
        if (res && res.status === 404) {
            show(INVALID_VIEW);
            return;
        }
        el('inviteText').textContent = '';
        showError(body.error || 'Could not load the invitation; reload the page to try again.');
        return;
    }
    show(invitationView(body));
    el('inviteAccept').addEventListener('click', async () => {
        el('inviteAccept').disabled = true;
        el('inviteError').hidden = true;
        const accepted = await fetch(`${location.pathname}/accept`, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' } }).catch(() => null);
        const result = accepted ? await accepted.json().catch(() => ({})) : {};
        if (!accepted || !accepted.ok) {
            el('inviteAccept').disabled = false;
            showError(result.error || 'Could not join; please try again.');
            return;
        }
        location.assign(`/t/${result.tenant.id}/`);
    });
}

if (typeof module !== 'undefined') {
    module.exports = { invitationView, INVALID_VIEW };
} else {
    initInvite();
}
