# ShipScope server

The SaaS-pivot backend scoped by `@context/foundation/prd.md`, deployed to Render (see
`@context/foundation/infrastructure.md` for why Render). What exists so far:

- **Pipeline proof** (`web.js` health routes, `worker.js` heartbeat): a Web Service and a Background Worker
  both deploy and both reach a real Postgres instance.
- **Tenant data model** (FR-002/FR-003, `lib/tenants.js`): tenants, users and admin/member memberships, with
  Row-Level Security on `memberships`.
- **GitHub sign-in** (FR-001, `web.js` + `lib/github-oauth.js` + `lib/sessions.js`): sign in through the
  ShipScope GitHub App, server-side sessions, create a tenant and list its members over HTTP.
- **Invitations and member management** (FR-003, `lib/invitations.js`): admins create one-time invitation
  links; the invitee signs in and accepts. Admins remove members, members can leave, a tenant always keeps an admin.

- **GitHub App connection** (FR-004/FR-006, `lib/github-app.js` + `lib/github-connections.js`): an admin
  installs the ShipScope GitHub App on their organization's repos, links that installation to the tenant and
  chooses which of its repos to track.

- **Deployment ingestion** (FR-005, `worker.js` + `lib/deployment-sync.js`): every 15 minutes the Background
  Worker pulls new GitHub deployments of every tracked repo into the tenant's `deployments` table, with the
  Jira issue keys from each deploy's commit range and rollback detection. A daily cleanup applies the tenant's
  retention (`lib/retention.js`).

- **Versions and environment drift** (`lib/version-resolution.js`, `lib/env-drift.js`, `lib/tree-diff.js`): each
  deploy's version comes from the deployment's `payload` (`version` and/or `sha`, written by the pipeline), else the
  repo's version file (`version=<ref>` at the deployed commit, for repos whose QA/PROD deploy trigger commits), else
  a GitHub Release or tag on its commit, else a version-like string in the commit message; commit ranges are compared between real refs only (a release/tag name or a sha, never that
  free-text label). After each pass the latest successful deploys of test -> qa -> prod are compared: commit
  counts are kept as context, the git trees decide (same tree, or a difference only in the repo's
  drift-ignore patterns, means no drift; a comparison that can't be trusted is "unknown", never "same"). Drift
  is stored on the tracked repo and only recomputed when a latest deploy changed or the last attempt failed.
  An admin sets the version file and ignore patterns per repo (`PUT .../github/repos/:repoId/settings`).

- **Dashboard** (`docs/`, served by the Web Service at `/t/<tenantId>/`): the existing page, whose
  `app-data.js` recognizes that path and loads the tenant's data from `/api/tenants/<tenantId>/dashboard-data`.
  Opened anywhere else, the page shows built-in sample data.

Each deploy also records whether its GitHub Actions run was started by hand (`manual`, needs the App's
**Actions** read permission; without it the flag stays unknown) and the creator's public display name
(`lib/deployment-people.js`; both display-only, a failed lookup never fails the sync).

- **Feature flags** (`lib/flags.js`, contract `schemaVersion: 2`): pushed from outside, never read by ShipScope
  itself -- each tenant keeps flags its own way (build-time files, a runtime API, a flag service, or none). An admin
  names the tenant's *flag sources* ("LaunchDarkly", "Frontend CI", ...), each with a kind (`build`/`runtime`), a
  priority and optionally a component (tracked repo); each source sends the **full state** of its flags for the
  environments it covers, with its own token. Flags it no longer lists there are marked removed; values are
  `off`/`on`/`partial` (+ rollout %); a sender's `changedAt` is kept (within 7 days back / 5 minutes ahead) and an
  older message never undoes a newer one. Several sources of one kind fold into the dashboard's `build`/`runtime-be`
  slot by priority, then by the latest change. Not a port of the file-based sync's `flag-ingest.js` (schemaVersion 1, the
  single-tenant contract): this one replaces it for the server.

- **Jira connection** (FR-007, `lib/atlassian.js` + `lib/jira-connections.js`): an admin connects the tenant's
  Jira Cloud through Atlassian OAuth 2.0 (3LO), read-only scopes plus `offline_access`. Only the refresh token is
  stored, encrypted with AES-256-GCM (`lib/secret-box.js`, key `TOKEN_ENCRYPTION_KEY`, bound to the tenant id);
  access tokens are minted per use under a row lock, since Atlassian rotates refresh tokens. One Jira site per
  tenant (an admin picks it when the grant covers several). A revoked or expired grant shows up as `lastError`.

- **Jira issues** (FR-008/FR-009, `lib/jira-sync.js` + `lib/jira-model.js`): an admin picks boards of any type
  (company-managed `scrum`, team-managed `simple`, `kanban`); a board's
  sprints define the PIs (`Sparks 27.3.2` -> `PI-27.3`; a team that doesn't name sprints after a PI gets each sprint
  as its increment) and scope the sync to its team (only issues in that board's sprints). Each worker pass fully
  re-syncs every board's current PI (plus the Epics its issues belong to) and replaces what was stored for it; a
  board's first sync also takes the previous PI; earlier PIs stay as the snapshot taken while they were current
  (the file-based per-PI shard model). The dashboard reads the index from `dashboard-data` and one PI's issues from
  `/api/tenants/:id/jira-issues`.
- Each board has its own rhythm, so SAFe and non-SAFe teams can share a tenant: `auto` (default: PIs when any of the
  board's sprints follows the PI naming, else every sprint on its own), `pi` (sprints grouped by PI; an admin's
  template such as `PI {pi} / Iteration {n}` replaces the default `27.3.1` naming -- `{pi}` dotted digits, `{n}` a
  number, `*` any text, the rest literal, never a raw regex), `sprint`, `release` or `flow`. Increments are ordered by
  when their sprints started (names need not contain numbers).
  - `release`: the increment is a version of the board's project (`fixVersion`, named `<project key> <version>` unless
    the version already starts with the key): the unreleased one due first is current (else the last released one),
    and its issues are the project's issues with that fixVersion. Archived versions are ignored.
  - `flow` (Kanban): the increment is a calendar month (`Flow 2026-10`, UTC): issues resolved in it and, while it is the
    current month, everything in progress. A board's first sync also takes the previous month.
  - `auto` on a board without sprints (a kanban board, or a team-managed one with sprints off) picks `release` when its
    project has an unreleased version, else `flow`. Both are scoped by the board's project (its `location`), not its
    filter. A release or flow month is its own single "sprint" in the index and on its issues, so the dashboard's
    sprint filter and charts need no special case. Versions are read with `read:jira-work`: no new consent. When the selected boards are in more than one current increment, the index
  starts with `@now` (`kind: "now"`, `label: "Now: PI-27.3, Sprint 7"`, `includes`), the default, whose issues are every
  board's current increment together.

Not yet: GitHub webhooks.

This directory is a separate dependency boundary from the repo root: its own `package.json` and the **only
place in this repo with third-party dependencies** (`pg`, `fastify`, `@fastify/cookie` — see `@CLAUDE.md`'s
"Backend (server/)" section). Root `npm test` still only runs the top-level `test/*.test.js` scripts.

## HTTP API

| Route | Auth | What it does |
|---|---|---|
| `GET /health` | — | Liveness (Render health check). |
| `GET /health/db` | — | Postgres reachability; 503 if not. |
| `GET /health/worker` | — | For an uptime monitor: `{ status: "ok" \| "degraded" \| "down", checks }`. 503 (`down`) when the worker sent no heartbeat for 2 minutes, a configured sync (deployments, Jira, and the flags tick when `TOKEN_ENCRYPTION_KEY` is set) has not succeeded for 3 × `SYNC_INTERVAL_MINUTES` + 5 minutes, or a webhook request waits over 10 minutes; 200 `degraded` when syncs run but some tenants' fail. Ages and counts only, never tenant data or error text. |
| `GET /api/suite/connections?organization=<alias>` | suite signature | Only with `SUITE_CONNECTIONS_SECRET`: the suite's Admin Console reads whether the workspaces linked to that organization are connected to GitHub and Jira (below, "Suite connections summary"). 404 without the variable. |
| `GET /auth/github/login` | — | Sets a short-lived `oauth_state` cookie and redirects to GitHub. |
| `GET /auth/github/callback` | — | Checks `state` against the cookie (CSRF), exchanges the code, upserts the user, sets the `sid` session cookie, redirects to `/me`. |
| `GET /auth/login` | — | Where a browser without a session signs in (`returnTo` as for GitHub): a redirect to `/auth/github/login`, or with `SUITE_ISSUER` set a page in the suite's look (no script, `lib/auth-pages.js`, `ui/auth.css`): Continue with work account first, GitHub second. A sign-in that fails (a bad state, a cancelled or refused sign-in, an installation the user cannot see, a suite-only workspace) answers a browser a page with the reason and "Try again" (back through sign-in to the same `returnTo`); any other client gets the same status with JSON. |
| `GET /auth/suite/login` | — | Only with `SUITE_ISSUER` (design-docs/SUITE-LOGIN-PLAN.pl.md): sets a short-lived `suite_state` cookie (state, nonce, PKCE verifier, `returnTo`) and redirects to the suite's identity service (`openid profile`, S256). 502 when it is not reachable. |
| `GET /auth/suite/callback` | — | Checks `state` against the cookie (400), exchanges the code with the client secret and the verifier, checks the ID token (RS256 with the issuer's JWKS, `iss`, `aud`, `azp`, `exp`, `nonce`; else 502), upserts the person (`users.suite_sub`, no e-mail), sets their memberships in the workspaces linked to the organizations in the token (`admin` → admin, `editor`/`viewer` → member, none → left; the last admin is never lowered or removed), sets `sid` and redirects. |
| `POST /auth/logout` | session | Deletes the session, clears the cookie. 204. |
| `GET /me` | session | `{ user, tenants: [{ id, name, role }] }`. |
| `POST /tenants` | session | Body `{ "name": "..." }`. Creates a tenant with the caller as admin. 201. |
| `DELETE /tenants/:tenantId` | session + admin | Body `{ "confirmName": "<the tenant's name>" }` (trimmed, exact; else 400). Deletes the tenant and all its data -- every tenant table cascades from `tenants`; users stay. ShipScope's Jira webhook is removed on Atlassian's side first (best effort); the GitHub App stays installed on GitHub. 204; 403 for a member, 404 for an outsider. |
| `PUT /tenants/:tenantId/settings` | session + admin | Body with any of `deploymentRetentionDays` (7–730), `insightsEnabled`, `suiteOrganization` (a suite organization's alias, or `null` to unlink; 409 when another workspace has it; audited `suite_organization_changed`). |
| `GET /tenants/:tenantId/members` | session + member | Members with roles. 404 for a tenant you're not in, same as one that doesn't exist. |
| `DELETE /tenants/:tenantId/members/:userId` | session + admin, or yourself | Removes a member or leaves. 409 for the last admin. 204. |
| `POST /tenants/:tenantId/invitations` | session + admin | Body `{ "role": "member" \| "admin" }`. Returns `{ invitation: { id, role, expiresAt }, url }`; the URL is shown only here. 201. |
| `GET /tenants/:tenantId/invitations` | session + admin | Pending invitations (id, role, creator, expiry), never their tokens. |
| `DELETE /tenants/:tenantId/invitations/:invitationId` | session + admin | Revokes a pending invitation. 204, or 404 if not pending. |
| `GET /invitations/:token` | session (else sign-in and back) | A browser (`Accept: text/html`) gets the page to join (`ui/invite.html`/`invite.js`: who invites, as what, a Join button; the workspace name only ever as text). Any other client: `{ tenant, role, status, alreadyMember }`; `status` is `pending`, `accepted`, `revoked` or `expired`. |
| `POST /invitations/:token/accept` | session | Joins the tenant with the invitation's role. 201; 404 unknown, 410 no longer pending (with `status`), 409 already a member. |

GitHub App routes (only when the `GITHUB_APP_*` variables are set):

| Route | Auth | What it does |
|---|---|---|
| `GET /tenants/:tenantId/github` | session + member | `{ installations: [{ installationId, accountLogin, accountType }], repos: [{ repoId, fullName, installationId }] }`. |
| `GET /tenants/:tenantId/github/install` | session + admin | Redirects to GitHub to install the App (state cookie). With `?from=start` (the only value) the round trip ends in the wizard (`/t/:tenantId/start`) instead of Settings → GitHub. |
| `GET /github/setup` | session | The App's Setup URL. Checks the state, then signs the user in again so the callback can verify the installation (below) and link it; ends on the settings page (`/t/:tenantId/settings#github`). `setup_action=request` (an org owner must approve) returns 202. Without `state` (the App was installed or changed on GitHub itself) it links nothing and answers a page that says to start from Settings → GitHub → Install. |
| `GET /tenants/:tenantId/github/installations/:installationId/repositories` | session + admin | The installation's repos from GitHub, each with `tracked`. |
| `PUT /tenants/:tenantId/github/repos/:repoId` | session + admin | Body `{ "installationId": 123 }`. Tracks the repo if GitHub lists it for that installation. Idempotent. |
| `DELETE /tenants/:tenantId/github/repos/:repoId` | session + admin | Stops tracking (and drops the repo from every flag source's scope). 204, or 404. |
| `PUT /tenants/:tenantId/github/repos/:repoId/settings` | session + admin | Body `{ "versionFile": "trigger.properties" \| null, "driftIgnorePaths": [".github/", "README.md"] }` (repo-relative, no leading `/` or `..`; at most 50 patterns; `dir/` = prefix from the repo root, a pattern with `/` = exact path, a bare name = that file name at any depth, `*` = anything but `/`). Clears the stored drift so the next sync recomputes it. 404 if the repo isn't tracked. |
| `GET /tenants/:tenantId/github/repos/:repoId/flag-files` | session + admin | Proposes flags files for a code source: files named like flags (`flags.json`, `feature-flags.yaml`, `featureFlags.ts`, ...; JSON, YAML or TS/JS, outside tests, builds and dependencies, never `.env`/`.properties`) at the latest prod deployment (else any environment's, else the default branch). A file per environment becomes one `{env}` template with `envNames`. `{ ref, truncated, candidates: [{ file, envNames?, path?, flags? \| error?, readFrom }] }`: each read through the isolated parser, as is or under a common key (`flags`, `features`, ...); `flags` holds states only, an `error` no value. 404 if the repo isn't tracked. |
| `POST /tenants/:tenantId/github/repos/:repoId/flag-preview` | session + admin | Body `{ "code": { ... } }` (as for a code source; same checks): how the reading would come out at each environment's latest successful deployment, before saving. `{ envs: [{ env, ref, file, flags? \| error? }] }`. |
| `PUT /tenants/:tenantId/github/repos/:repoId/environments` | session + admin | Body `{ "envMap": { "staging": "qa", "prod-eu": "skip" } }` (at most 50 names; values `test`, `qa`, `prod` or `skip`): which GitHub environment is which, compared without case; names it doesn't list keep the default rule (`production` → `prod`, `dev` → `test`, ...). A changed map syncs the repo's deployments again from the start, so ones the old map skipped are picked up; deployments already stored keep their environment. Returns `{ repoId, envMap, resynced }`; 404 if the repo isn't tracked. `GET .../github` lists each repo's `envMap` and `seenEnvironments` (the GitHub names the sync came across). |
| `POST /tenants/:tenantId/github/repos/:repoId/resync` | session + admin | Reads the repo's deployments again from the start (PRB-19): drops its stored deployments and their issue history (`issue_deployments`), resets the cursor and the drift, queues a sync (within a minute with the worker running). The rebuilt records follow today's rules, up to the newest 2000 deployments GitHub lists. Audited `repo_resynced`. Returns `{ repoId, removed }`; 404 if the repo isn't tracked. Settings → GitHub → pencil → Sync deployments again. |
| `PUT /tenants/:tenantId/github/repos/:repoId/flag-stance` | session + admin | Body `{ "flagStance": "unknown" \| "none" }`: `none` declares the repo has no feature flags (deployed code is live). A repo some flag source covers counts as tracked either way (`componentsOrder[].flagCoverage`). 404 if the repo isn't tracked. |
| `PUT /tenants/:tenantId/github/repos/:repoId/role` | session + admin | Body `{ "serviceRole": "frontend" \| "backend" \| null }`: what the repo is, for the dashboard's "frontend on, backend off" warning (sent as `componentsOrder[].serviceType` `FE`/`BE`). `null` = not said: no warning. 404 for an untracked repo. A repo the service catalog names takes its role from there instead. |
| `PUT /tenants/:tenantId/github/service-catalog` | session + admin | Body `{ "repoId": 123, "path": "service-catalog.yaml" }`: the organization's service catalog (AN4, suite contract 0.33.0) is read from that file of a tracked repo at the repo's next sync (queued here), checked against `schemas/service-catalog.v0.33.0.schema.json`, its references and the linked suite organization. Its services' kind (frontend/backend) sets each repo's role; owners are shown by name, as information. Audited `service_catalog_set`. 404 for an untracked repo, 400 for a path with `..`, a wildcard or a name not ending in `.yaml`/`.yml`/`.json`. |
| `DELETE /tenants/:tenantId/github/service-catalog` | session + admin | Stops using the catalog; repos go back to their hand-set roles. 204, or 404 when none is set. Audited `service_catalog_removed`. |
| `DELETE /tenants/:tenantId/github/installations/:installationId` | session + admin | Unlinks the installation and its tracked repos (it stays installed on GitHub). 204, or 404. |

Dashboard:

| Route | Auth | What it does |
|---|---|---|
| `GET /` | — | Signed out: to sign-in. Signed in: to the first tenant's dashboard, or `/start` without a tenant. |
| `GET /start` | session (else sign-in and back) | The first-run wizard's step 2 (`ui/start.html` + `ui/start.js`): the sources to read and the workspace's name; Continue posts to `POST /tenants`, then opens `/t/<tenantId>/start`. |
| `GET /t/:tenantId/start` | session + admin (else sign-in and back; a member is sent to `/t/:tenantId/`, others get 404) | The wizard's steps 3 and 4: connect GitHub (install, track repositories), Jira and a flag source, then invite the team. It calls only the JSON routes below. |
| `GET /t/:tenantId/settings` | session + member (else sign-in and back) | The settings page (`ui/settings.html` + `ui/settings.js`): workspace (retention, members, invitations), GitHub (installations, tracked repos and their version file / drift-ignore paths), Jira (connect, site, boards and each board's rhythm, sync now) and feature-flag sources (tokens shown once). It only calls the JSON routes below, which check roles; members see it read-only. For admins it opens with a **Getting started** checklist read off those same answers (no request of its own): install the App, track repos, first deployments (required; when a repo synced but has none, it says how GitHub Deployments come about), then Jira, boards, flags and the team (optional); each step done / waiting / problem / to do, hideable per browser once GitHub is done, back via `#getting-started`. `GET /tenants/:tenantId/github` gives each repo's `deployments` count for it. A dashboard with no data at all shows a banner linking there (`#setupBanner`, API mode only). Linked from the dashboard header (`#settingsLink`, shown only when served by this server). |
| `GET /ui/:asset` | — | The settings pages' scripts and styles (`ui/*.js`, `ui/settings.css`) and the dashboard files they reuse (`style.css`, `favicon.svg`, `app-html.js`); an allowlist, like `/t/:tenantId/:asset`. |
| `GET /api/features` | — | `{ githubApp, jira, githubWebhooks, jiraWebhooks }`: which optional parts this server has configured, so the settings page doesn't offer the others. |

Webhooks (migration `013`; the worker picks up what they ask for every 30 seconds):

| Route | Auth | What it does |
|---|---|---|
| `POST /webhooks/github` | `X-Hub-Signature-256` with `GITHUB_APP_WEBHOOK_SECRET` (route off without it) | A `deployment_status` (or `deployment`) event queues a sync of its repo, in every tenant that tracks it. Other events are accepted and ignored. 202 `{ queued }`; 401 for a missing or wrong signature, 400 for a body that isn't JSON, 415 for one that isn't `application/json`. |
| `POST /webhooks/jira` | `Authorization: Bearer <JWT>`, HS256 with `ATLASSIAN_CLIENT_SECRET` | An issue event from a webhook ShipScope registered queues a sync of the tenant(s) it names (`matchedWebhookIds`, else the issue's site). 202 `{ queued }`; 401 for a missing, forged, expired or non-HS256 token, and with `JIRA_WEBHOOK_REQUIRE_EXP=1` one without `exp` (off by default: Atlassian does not document the claims, so a token without `exp` is accepted and logged as `jira webhook token without exp`; refusals log `webhook refused` with the reason). |
| `GET /t/:tenantId/` | session + member (else sign-in and back) | The dashboard page (`docs/index.html`). |
| `GET /t/:tenantId/:asset` | — | `style.css`, `favicon.svg`, `app-*.js` only (the same public code GitHub Pages serves). |
| `GET /api/tenants/:tenantId/jira-issues?pi=PI-27.3` | session + member | One PI's issues (what a `data/jira-issues/<PI>.json` shard holds); `pi=@now` gives every board's current increment together; `pi=@changes` gives the work items read from the tracked repos (F1: changes as Epics over their tasks, `lib/work-items.js`). |
| `GET /api/tenants/:tenantId/suite-apps` | session + member | The suite's app switcher (contract 0.38.0): for a person signed in through the suite in a workspace linked to a suite organization, `{ organization, current: "di-release", apps: [{ app, name, url, access, mark }] }` from the identity service (`lib/suite-apps.js`, cached 5 minutes); otherwise, or when the identity service cannot answer, `{ apps: null }` and the page shows no menu. |
| `GET /api/tenants/:tenantId/dashboard-data` | session + member | Everything the page loads (shapes in CLAUDE.md, "Dashboard data"): `deployments` (repo short name as `component`; `version` is the resolved release/tag/version-file/message label, else the short sha; `driftBehind` on each environment's latest successful deploy), `issueDeployments`, `componentsOrder` (tracked repos), `lastSyncedAt`, `flagsMeta`/`flagStates`/`flagStateHistory` (flags some source still reports; each value also carries `state`, `rollout` and `sourceName`); `jiraIndex` (current increment -- `@now` when boards are in different ones -- and every synced increment with its `kind` (`pi`/`sprint`/`now`) and sprints) and `issueStatusIndex` (per issue key, its newest PI). |

Deployments and settings:

| Route | Auth | What it does |
|---|---|---|
| `GET /tenants/:tenantId/deployments` | session + member | Newest first. Optional `repoId`, `environment` (`test`/`qa`/`prod`), `limit` (default 100, max 500). Each: `deploymentId, repo, environment, status, sha, deployedAt, deployedByLogin, workflowRunUrl, durationMs, commitUrl, rollbackToSha, relatedIssues, issueCommitTypes`. |
| `GET /tenants/:tenantId/settings` | session + member | `{ name, deploymentRetentionDays, insightsEnabled }`. |
| `PUT /tenants/:tenantId/settings` | session + admin | Body `{ "deploymentRetentionDays"?: 7..730, "insightsEnabled"?: true }`, at least one (an empty body is a 400); the other setting stays. Retention (default 90) is applied by the next daily cleanup; `insightsEnabled` (default off) shows the dashboard's Insights tab (`capabilities.insights` in the dashboard data). Each change is in the settings activity. |

Jira (only when the `ATLASSIAN_*` variables and `TOKEN_ENCRYPTION_KEY` are set):

| Route | Auth | What it does |
|---|---|---|
| `GET /tenants/:tenantId/jira/connect` | session + admin | Redirects to Atlassian's consent screen (state cookie naming the tenant). With `?from=start` it ends in the wizard instead of Settings → Jira. |
| `GET /auth/atlassian/callback` | session + admin | The app's callback URL. Checks the state, exchanges the code, keeps the Jira sites the grant can read; ends on the settings page (`/t/:tenantId/settings#jira`). 400 for a bad state, declined consent or no Jira site; 502 when Atlassian rejects the code or grants no offline access. |
| `GET /tenants/:tenantId/jira` | session + member | `{ connected: false }` or `{ connected: true, site: { cloudId, url, name } \| null, sites?, connectedAt, lastError }` (`sites` only while none is chosen). Never a token. |
| `PUT /tenants/:tenantId/jira/site` | session + admin | Body `{ "cloudId": "..." }`, one of the sites the grant covers. Choosing another site drops the chosen boards and synced issues (board ids belong to one site). |
| `GET /tenants/:tenantId/jira/boards` | session + admin | Every board of the site `{ boards: [{ boardId, name, type, projectKey, projectName, selected }] }`; `type` is `scrum`, `simple` (a team-managed project's board) or `kanban`. |
| `PUT /tenants/:tenantId/jira/boards` | session + admin | Body `{ "boardIds": [10, 11] }` (at most 50): the boards to sync, replacing the selection; each must be a board of the site (else 400); any type -- a kanban board syncs in the `flow` (or `release`) rhythm. Issues of boards no longer selected are removed. |
| `PUT /tenants/:tenantId/jira/boards/:boardId` | session + admin | Body `{ "rhythm": "auto" \| "pi" \| "sprint" \| "release" \| "flow", "piTemplate": null \| "PI {pi} / Iteration {n}" }` (both required): how a selected board's work groups into increments. A template only goes with `pi`/`auto` and must contain `{pi}` once (else 400). A change drops the board's stored issues; the next sync takes them again in the new rhythm. `GET .../jira/boards` returns `rhythm`, `piTemplate` and `currentIncrement` for selected boards. |
| `GET /tenants/:tenantId/jira/flag-fields` | session + admin | `{ fields: [{ id, name, type }] }`: the site's custom fields an issue can name feature flags in (`text`, `labels`, `options`). |
| `PUT /tenants/:tenantId/jira/release-link` | session + admin | Body `{ "type": "label", "prefix": "release:" }` (the default), `{ "type": "fixVersion", "prefix"?: "" }`, `{ "type": "field", "id": "customfield_10060" }` (a text or select field among `flag-fields`; else 400) or `{ "type": "none" }`: how issues name their release line `R1…Rn` (pdi contract 0.4.0). Each sync stores the line of every issue it read in `release_lines` (the lowest when an issue names several) and removes it when the issue no longer names one; the dashboard data carries them as `releasePlan`. Shown in `GET .../jira` as `releaseLink`. Audited. |
| `PUT /tenants/:tenantId/jira/flag-link` | session + admin | Body `{ "type": "none" }`, `{ "type": "label", "prefix": "flag:" }` or `{ "type": "field", "id": "customfield_10050" }`: how issues name their flags (a field must be one of `flag-fields`; else 400). Each sync stores the flag keys an issue names (`featureFlags` in its data); the dashboard links them, together with the sender's and the hand-set ones. Shown in `GET .../jira` as `flagLink`. |
| `POST /tenants/:tenantId/jira/sync` | session + admin | Syncs now (the worker also does every pass). Returns `{ boards, issues, currentPi }`. |
| `GET /tenants/:tenantId/jira/projects` | session + admin | The chosen site's projects `{ projects: [{ id, key, name }] }`; proves the connection works. 409 when not connected, no site is chosen, or the grant was revoked. |
| `DELETE /tenants/:tenantId/jira` | session + admin | Removes ShipScope's Jira webhook on Atlassian's side (best effort), then forgets the connection and its token. 204, or 404. |

Feature flags:

| Route | Auth | What it does |
|---|---|---|
| `POST /tenants/:tenantId/flag-sources` | session + admin | Body `{ "name": "LaunchDarkly", "kind": "build" \| "runtime", "priority"?: 0..1000, "repoIds"?: [123, ...], "tokenExpiresInDays"?: 1..730 \| null, "tokenEnvironments"?: ["qa", ...] \| null, "staleAfterMinutes"?: 5..43200 \| null, "origin"?: "push" \| "code" \| "endpoint", "code"?: { "file", "format"?, "path"?, "valuePath"?, "keyField"?, "rolloutPath"?, "prefix"?, "keys"?, "envNames"? }, "endpoint"?: { "urls": { "prod"?: "https://...", "qa"?, "test"? }, "format"?: "json" \| "yaml", "path"?, "valuePath"?, "keyField"?, "rolloutPath"?, "prefix"?, "keys"?, "tokenHeader"?: "x-..." }, "endpointToken"?: "..." }` (priority defaults to 0 for build, 100 for runtime; the first token's lifetime and environments as for `.../tokens` below). Returns `{ source, token: { id, token, expiresAt, environments } }`; the token (`shpi_...`) is shown only here, only its SHA-256 is stored. `repoIds` are the services the source covers (none: its flags are listed but no service's state uses them); the older `"repoId": 123 \| null` names one, never together with `repoIds`. With `origin: "code"` (a `build` source over exactly one repo) ShipScope reads `code.file` itself at each environment's latest successful deployment (`{env}` = the environment, or `envNames[env]`; `.env`/`.properties` need `prefix` or `keys`); it gets no token (`token: null`) and refuses one later. With `origin: "endpoint"` (a `runtime` source; needs `TOKEN_ENCRYPTION_KEY`) ShipScope polls `endpoint.urls` itself (`lib/endpoint-flags.js`), sending `endpointToken` as `Authorization: Bearer ...` or in `tokenHeader`; the token is stored sealed and never returned (`hasEndpointToken` says whether there is one), and no ingest token is made. 201; 409 for a taken name, 404 for an untracked repo, 400 for a code or endpoint config that does not hold. |
| `GET /tenants/:tenantId/flag-sources` | session + admin | `{ sources: [{ id, name, kind, priority, repoIds, repoId (the first of them), staleAfterMinutes, effectiveStaleAfterMinutes, environments: [{ env, observedAt, state: "fresh" \| "stale" \| "error" \| "unknown" }], createdAt, lastIngestAt, lastIngest: { flags, changed, removed, stale } \| null, lastError: { at, message } \| null, tokens: [{ id, createdAt, lastUsedAt, expiresAt, environments }] }] }`, never the tokens. `lastError` is the latest refused message of that source (400 with the reason, an expired token's 401 or an out-of-scope 403); it is current while newer than `lastIngestAt`. |
| `PUT /tenants/:tenantId/flag-sources/:sourceId` | session + admin | Body `{ name, kind, priority, repoIds, staleAfterMinutes? }` (or the older `repoId`): rename, change the kind, the precedence, the services it covers or how long a full confirmation stays fresh (left out = unchanged, `null` = the kind's default: runtime a day, build never); for an endpoint source also `endpoint` and `endpointToken` (left out = unchanged, `null` removes the token). A complete message confirms each environment it covers; a refused one newer than that makes it `error`. |
| `POST /tenants/:tenantId/flag-endpoint-test` | session + admin | Body `{ "endpoint": { ... }, "endpointToken"?: "..." \| null, "sourceId"?: uuid }`: reads the endpoint per environment now, saved or not (without `endpointToken`, a saved source's own token), and returns only what was parsed: `{ envs: [{ env, host, flags? \| error? }] }`, never the answer itself. 10 per workspace, then one every 6 s (429 + `Retry-After`). |
| `POST /tenants/:tenantId/flag-endpoint-signing/rotate` | session + admin | Replaces the workspace's signing secret with a new random one and returns it like the route below, once more readable there. The old secret stops at once: until the customer's endpoint has the new one, it refuses ShipScope's reads, which show as errors and keep the flags. |
| `GET /tenants/:tenantId/event-subscriptions` | session + admin | Outgoing events (G1.5, `lib/outgoing-events.js`): `{ subscriptions: [{ id, url, types, createdAt, lastDeliveredAt, lastError, lastErrorAt, pending }] }`. |
| `POST /tenants/:tenantId/event-subscriptions` | session + admin | Body `{ "url": "https://…", "types": ["release.stage_changed", "feature.released"] }` (a public https address, `checkUrl()`; at most 5 per workspace; else 400). `201 { subscription }`. Audited. |
| `DELETE /tenants/:tenantId/event-subscriptions/:subscriptionId` | session + admin | Removes it and what waits for it; 404 when unknown. Audited. |
| `GET /tenants/:tenantId/audit-events` | session + admin | The workspace's audit log, newest first (at most 100): `{ events: [{ at, kind, subject, actor }] }`, `kind` one of `AUDIT_EVENT_KINDS` in `lib/audit-log.js` (the secret events below plus members, invitations, GitHub accounts, repositories, flag sources and tokens, flag details, Jira's site, boards and flag convention, retention); `subject` what changed, `actor` a GitHub login. Never a secret or a token. |
| `GET /tenants/:tenantId/secret-events` | session + admin | The audit log of the workspace's secrets, newest first (at most 100): `{ events: [{ at, kind, subject, actor }] }`, `kind` one of `signing_secret_viewed`, `signing_secret_rotated`, `endpoint_token_set`, `endpoint_token_removed`, `jira_connected`, `jira_disconnected`; `subject` the source or Jira site, `actor` a GitHub login. Never a secret. |
| `GET /tenants/:tenantId/flag-endpoint-test/:testId` | session + admin | The result of a "Test" the worker ran because the stored token is sealed for it (the POST answered `202 { pending: true, testId }`): `{ status: "pending" }` or `{ status: "done", envs }`, kept a day. |
| `GET /tenants/:tenantId/flag-endpoint-signing` | session + admin | How the customer's endpoint tells ShipScope's requests from anyone else's: `{ secret, algorithm: "HMAC-SHA256", signedText, headers }`. Every request carries `X-ShipScope-Timestamp` (Unix seconds) and `X-ShipScope-Signature: v1=<hex HMAC-SHA256 of "<timestamp>.GET.<full URL>">`. The secret is per workspace, derived from `TOKEN_ENCRYPTION_KEY`. |
| `DELETE /tenants/:tenantId/flag-sources/:sourceId` | session + admin | Deletes the source with its tokens, values and history. 204, or 404. |
| `POST /tenants/:tenantId/flag-sources/:sourceId/tokens` | session + admin | Another token for the source (rotation without downtime). Optional body `{ "expiresInDays"?: 1..730 \| null, "environments"?: ["test" \| "qa" \| "prod", ...] \| null }`: the token expires after that many days (left out: 365; `null`: never) and may send only those environments (left out or `null`: all). Returns `{ id, token, expiresAt, environments }`. 201. Tokens made before migration `017` never expire and send every environment. |
| `DELETE /tenants/:tenantId/ingest-tokens/:tokenId` | session + admin | Revokes a token. 204, or 404. |
| `GET /tenants/:tenantId/flags` | session + member | `{ flags: [{ key, description, senderDescription, manualDescription, links: { sender, manual, jira, commit }, suggestions, states, components }] }`: every flag a source still reports, its Jira links by origin (the sender's `jiraKeys`, set by hand, named in Jira -- see `PUT .../jira/flag-link` --, and `Flag:` trailers in deployed commits, `flag_commit_links`, minus the keys an admin dismissed) and its effective state per environment. |
| `PUT /tenants/:tenantId/flags/:key` | session + admin | Body `{ "description": null \| "...", "jiraKeys": ["ABC-1"] }` (both required; at most 500 chars, 50 keys): what an admin sets by hand -- a description shown instead of the sender's (null: the sender's again) and linked issues. A sender's message never overwrites them. 404 for an unknown flag. |
| `POST /tenants/:tenantId/flags/:key/suggestions` | session + admin | Body `{ "jiraKey": "ABC-1", "accept": true \| false }`: the answer to a suggested link (`suggestions` in `GET .../flags`: issues whose commits changed the flag in a flags file read from code). `accept` adds it to the hand-set links; otherwise it is dismissed and never suggested again for that flag. Returns `{ key, manualJiraKeys, suggestedJiraKeys }`; 404 for an unknown flag. |
| `POST /api/flags/ingest` | `Authorization: Bearer <ingest token>`, or from GitHub Actions `Authorization: Bearer <GitHub OIDC token>` with `X-ShipScope-Source: <tenant id>/<source id>` (RS256 from `token.actions.githubusercontent.com`, audience = `PUBLIC_BASE_URL`; the source must take OIDC tokens, cover the run's repository by id and allow its ref and the environments; 401 for a bad token or a source that takes none, 403 noted on the source otherwise; `last_ingest.sender` = repository@ref) | Body `{ "schemaVersion": 2, "observations": [{ "key", "env": "test"\|"qa"\|"prod", "state": "off"\|"on"\|"partial", "rollout"?: 0..100, "changedAt"?: ISO 8601 }], "complete"?: true, "environments"?: [...], "changedBy"?, "flags"?: [{ "key", "description"?, "jiraKeys"? }] }` (at most 5000 observations). `complete` (default `true`): flags of this source not listed for the covered `environments` (default: those in `observations`) are marked removed; `false` sends just changes. `flags` describes only keys observed in the same message. Returns `{ source, flags, changed, removed, stale, created }`; 401 for an unknown, revoked or expired token (an expired one is noted on its source); 403 when a token limited to some environments sends another (also noted); 429 with `Retry-After` when one token sends more than a burst of 60 messages, then one a second (in memory per web process, checked before the database); 503 with `Retry-After` when the workspace's previous message is still being written after 10 s (the wait for the per-tenant lock is bounded so a queued request gives its pooled connection back). The body is validated against `schemas/flags-ingest.v2.schema.json`; the sender's guide is `ONBOARDING.md`, "Sending feature flags". |
| `GET /api/flags/ingest/schema` | none | That JSON Schema (draft-07), as `application/schema+json`, for senders to check a message before posting it. |

`GET /tenants/:tenantId/github` also reports each tracked repo's `lastSyncedAt` and `lastSyncError`.

A member who isn't an admin gets 403 on admin routes; someone outside the tenant gets 404, same as for a
tenant that doesn't exist.

Request bodies, query strings and params are validated strictly (unknown fields and wrong types are a 400,
not stripped or coerced).

## Security model

- **Sessions**: a random 256-bit token in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` when
  `PUBLIC_BASE_URL` is https), valid 14 days. Postgres stores only its SHA-256, so a database dump can't be
  replayed as a session. Expired rows are ignored on lookup (not yet deleted by any job).
- **GitHub token**: the user access token from sign-in is used once to read `GET /user` and then discarded,
  never stored.
- **Pages**: every page and file is served with the Content-Security-Policy of `lib/content-security-policy.js`:
  scripts and styles only from this server's files (no inline script, event handler, `<style>` or `style=`), fonts
  and images from here, `fetch()` only to here, no framing. Why and what it does not cover:
  [design-docs/SECURITY.md](../design-docs/SECURITY.md). `browser-test/settings.test.js` opens Settings and the
  first-run wizard of this server in Chromium (on `TEST_DATABASE_URL`, with the fakes of `test/helpers/`) and fails on
  anything the policy blocks or a serious accessibility problem (axe-core).
- **Logs**: request logs strip the query string, so the OAuth `code`/`state` never reach them, and mask
  invitation tokens in paths (`/invitations/:token`). Unexpected errors return a generic 500; details stay in the log.
- **Invitations**: a 192-bit random token in the link, valid 7 days, single use; only its SHA-256 is stored.
  Accepting claims the invitation with one conditional `UPDATE`, so two people opening the same link at once
  can't both join. Opening a link signed out goes through sign-in and back; the return path is checked
  against an allowlist (`/invitations/<token>` only) both when it's set and before redirecting, so it can't be
  turned into an open redirect.
- **GitHub App installations**: the `installation_id` in GitHub's setup redirect comes back through the
  browser, so it can't be trusted on its own (installation ids are sequential numbers). The setup step
  sends the user through sign-in once more, and the callback links the installation only if
  `GET /user/installations`, called with that user's own token, lists it. An installation can be linked to
  one tenant only (a database-wide unique constraint), and a tracked repo can only reference an installation
  of its own tenant (a composite foreign key). The App authenticates with a JWT signed by its private key
  (RS256, `node:crypto`); installation tokens are minted per request and never stored.
- **Deployment sync** (worker): one pass every `SYNC_INTERVAL_MINUTES` (default 15) and one retention cleanup a
  day. The cleanup runs behind a Postgres advisory lock; the deployment, Jira and endpoint-flag passes are shared
  between worker instances instead (see "Scaling the worker" below). Each
  tenant is read under its own RLS scope -- the worker has no cross-tenant view either. All GitHub calls for a
  repo happen before its database transaction (30 s timeout each), and a repo's records, issue facts and
  cursor are written together. A failing repo stores its error on `tracked_repos.last_sync_error` and the
  pass continues. Rules ported from the file-based sync's `sync-github-deployments.js`: the cursor never passes a
  deployment that has no final status yet (unless it's stuck for 48 h); the newest *terminal* status
  decides (GitHub's `inactive` marker is ignored); a redeploy of the same commit inherits the previous
  record's issues instead of comparing a commit with itself; at most 200 new deployments per repo per pass,
  oldest first.
- **Fair syncs across tenants** (deployments and Jira alike): a pass starts with whoever waited longest
  (`last_attempt_at`, success or not, so a repo that keeps failing doesn't stay first in line), and each tenant
  gets `SYNC_TENANT_BUDGET_SECONDS` (default 120) of it. Past that budget no new repo or Jira board starts, and a
  repo stops between deployments with its cursor before what was left (drift then waits for a complete pass);
  the rest continues next pass, longest-waiting first. A rate limit pauses only the credential that got it --
  GitHub per App installation (`github_installations.rate_limited_until`, from `Retry-After` or
  `x-ratelimit-reset`, else 1 minute), Atlassian per tenant connection (`jira_connections.rate_limited_until`,
  from `Retry-After`, else 5 minutes) -- capped at an hour; it is shown in settings as a pause, not an error.
  Atlassian requests have a 30 s timeout like GitHub's. A webhook-requested sync that hits a pause is dropped
  from the queue; the periodic sync covers it.
- **Scaling the worker** (`lib/tenant-claim.js`): the deployment, Jira and endpoint-flag passes take no global lock.
  Each tenant is claimed for its job with a session advisory lock (`pg_try_advisory_lock(class, hashtext(tenant))`,
  classes 727101-727103), so any number of worker instances run side by side and never on the same tenant at once:
  a tenant another instance holds is skipped for this pass and counted as `busy` in the log line. Under the claim
  the pass reads again what is due, and a periodic pass leaves out repos and Jira connections attempted after it
  began, so a tenant just finished elsewhere is not synced twice. Within one instance `WORKER_CONCURRENCY` (1-8,
  default 1) tenants run at a time per job, and a tick that comes while the previous pass of that job still runs is
  skipped. Requests to customers' endpoints are limited to 2 at a time per host from one instance. A webhook or
  dashboard request whose tenant was busy stays queued for the next tick. Scale by adding worker instances on
  Render (each opens up to `WORKER_CONCURRENCY` extra database connections per job) or raising
  `WORKER_CONCURRENCY`; GitHub's and Atlassian's rate limits stay per installation and connection.
- **Webhooks**: verified before anything else -- GitHub's HMAC-SHA256 over the exact raw body (the JSON parser is
  bypassed on these routes), Atlassian's JWT pinned to HS256 with `exp`/`iat` checked (5 minutes of skew) -- and
  both compared in constant time. A delivery only ever queues a key (`sync_requests`: a repo id, a Jira webhook id
  or site), never data: the worker then reads the real state through the API, so a replayed or reordered delivery
  can at most cause one extra sync. `sync_requests` holds no tenant data and is the one table outside RLS: the web
  service can't know which tenants a repo belongs to; the worker matches them while walking tenants under their
  own scope, under the same per-tenant claims as the periodic syncs. Jira webhooks are registered by the worker per
  tenant with the `manage:jira-webhook` scope (filtered to the selected boards' projects, refreshed before
  Atlassian's 30-day expiry); a failure is shown in settings and never fails the sync.
- **Calls to customers' addresses** (`lib/safe-fetch.js`, for flags endpoints): https on port 443 only, no user
  info in the URL, no `localhost`/single-label/`.internal`/`.local` names. The name is resolved once and every address
  it resolves to must be public -- private, loopback, link-local (cloud metadata `169.254.169.254`), carrier NAT,
  multicast, reserved and documentation ranges are refused, IPv4-mapped and NAT64 IPv6 forms included
  (`forbiddenAddress()`) -- and the connection goes to that checked address (the certificate is still checked
  against the name), so DNS rebinding cannot redirect it. A redirect is an error, the whole request has a time
  limit (10 s) and the body a size limit counted after decompression (1 MB), and only the caller's headers are sent.
  One exception, **local mode** (below, "Running locally"): only for the connection with pdi, a receiver on this
  machine is allowed.
- **Endpoint sources** (`lib/endpoint-flags.js`): the customer's read-only token is sealed with `TOKEN_ENCRYPTION_KEY`
  (`lib/secret-box.js`) bound to the tenant, the source and its purpose, so a value copied elsewhere fails to open; no
  route returns it. Each request is signed per workspace (HMAC-SHA256 with a secret derived from the key). The answer
  is read like a flags file (isolated parser, value-free errors); "Test" returns only the parsed flags, and is limited
  per workspace because it calls out.
- **Polling endpoints** (worker, `lib/flag-poll.js`): a `flags` tick every minute (tenants claimed one by one, as above) reads the
  sources whose `next_poll_at` is due, at most 10 per workspace per tick, tenant by tenant under its own scope. Each
  source is read every `pollIntervalMinutes` (default 5, at least 2) with ±10% jitter; consecutive failures double the
  wait up to an hour, and a success resets it. A workspace has at most 20 endpoint sources. Opening a dashboard queues a
  `flags` request in `sync_requests` (keyed by the tenant), which the webhook tick drains by reading only the sources not
  read in the last minute and not failing, so reloading a page never hammers the customer's endpoint.
- **Deleting a workspace**: admins only, with the name typed back (checked before anything outside ShipScope is
  touched, and again in the deleting transaction, which locks the tenant row). One `DELETE FROM tenants` removes every
  row of it (all tenant tables cascade; `server/test/tenant-delete.test.js` checks each one is empty afterwards and
  another tenant is untouched). Render's database backups still hold the data until they expire. Backups, restoring
  and the quarterly restore test (`npm run verify-restore`): [KOPIE.pl.md](KOPIE.pl.md).
- **Retention**: records older than the tenant's `deployment_retention_days` are deleted daily, except each
  repo/environment's latest deployment and latest successful one. `issue_deployments` ("issue X first reached
  ENV") is never trimmed. Untracking a repo deletes its deployments. Flag changes (`flag_value_history`, the
  Deployment history's flag events) follow the same retention, keeping each source/flag/environment's latest change
  (`cleanupFlagHistory()`, migration `034`); current values are never trimmed, and one dashboard reads at most the
  newest 5000 changes (`HISTORY_READ_LIMIT`).
- **Dashboard files**: only an allowlist from `docs/` (`index.html`, `style.css`, `favicon.svg`, `app-*.js`) is
  read at startup and served from memory -- `docs/data/`, `components.json` and `jira-spaces.json` are never
  reachable, and no request path touches the filesystem. Responses carry `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. In SaaS mode the page never falls back to
  its built-in sample data (it would read as the tenant's own): a 401 goes through sign-in and back, any other
  error shows an empty dashboard with an "Error" badge.
- **Tenant isolation (RLS)**: every `memberships` query runs through `lib/scope.js`'s `withScope()`, which
  sets `app.current_tenant_id` / `app.current_user_id` with `set_config(..., true)` inside one transaction.
  Those settings end with the transaction, so a pooled connection can't carry a tenant into the next request.
  Policies (migration `002`): read your tenant's rows or your own rows; write only into the scoped tenant.
  `invitations` (migration `003`) is tenant-scoped the same way, plus a read-only policy for exactly one
  invitation whose token hash is set as `app.invite_token_hash` (how a not-yet-member reads the link).
  `github_installations` and `tracked_repos` (migration `004`), `deployments` and `issue_deployments`
  (migration `005`), `flag_sources`, `ingest_tokens`, `flags`, `flag_values` and `flag_value_history` (migration
  `008`), `jira_connections` (migration `009`), `jira_boards`, `jira_pis` and `jira_issues` (migration `010`),
  `release_lines` and `flag_commit_links` (migration `036`), `work_items` (migration `037`), `release_plans` (migration `038`),
  `event_subscriptions`, `event_state` and `event_outbox` (migration `039`) and the rest of `RLS_TABLES` in `lib/scope.js` are
  tenant-scoped the same way. An ingest request carries no session: like an invitation, it can read
  exactly the one `ingest_tokens` row whose hash it holds (`app.ingest_token_hash`), then works under that row's
  tenant, one ingest per tenant at a time (a transaction advisory lock).
  An unscoped query fails closed: zero rows, or an RLS error for a write.

## Outgoing events

A workspace's admin subscribes https addresses (Settings → General, "Outgoing events") to two events of the pdi
contract 0.48.0 (`server/schemas/event.v0.48.0.schema.json`, a pinned copy of `contract/event.schema.json` from tag
`contract-v0.48.0` of dbqm45/di-contract, where the suite contract lives since 2026-11-22; each event is checked against it
before it is queued):

- `release.stage_changed` `{ change, release, flag, from_stage?, to_stage, rollout }`: a flag of a repo plan
  (`release.yaml`) moved to another rollout stage on PROD;
- `feature.released` `{ change, release, tasks, released_at, environment: "prod" }`: every item of a release line is
  with users on PROD (`release: "R1"` = the MVP).

The worker's `events` job (every 5 minutes, one instance at a time) runs the Release plan tab's model
(`docs/app-model.js` in a `vm`, `lib/release-status.js`) for each tenant with a subscription and compares it with
`event_state`; the first look at a change only records it. `event-delivery` (every minute) POSTs what is due through
`safeFetch()` and retries a failure after 1, 2, 4… minutes up to an hour, at most 10 times. Receivers deduplicate by
the event's `id` and check the signature, made with the workspace's signing secret (the one endpoint requests carry,
Settings → Sources; replaced with `POST …/flag-endpoint-signing/rotate`):

```
X-ShipScope-Timestamp: 1793000000
X-ShipScope-Event: feature.released
X-ShipScope-Signature: v1=<hex HMAC-SHA256(secret, "1793000000.<raw body>")>
```

Check it in constant time, and refuse a timestamp more than a few minutes old.

## Connecting pdi

Settings → Integrations → pdi (admins; `GET/POST/DELETE /tenants/:tenantId/pdi-connection`,
`POST …/pdi-connection/test`; design-docs/PDI-CONNECTION-PLAN.pl.md). `POST { receiverUrl }` takes pdi-receiver's
public https address (in local mode also `http://127.0.0.1:8787` and other loopback addresses, see "Running locally")
and, in one step, creates a service token named "pdi", an event subscription to
`<receiverUrl>/events/shipscope` signed with a secret of its own, and the connection. The answer carries, once, what pdi
reads from its environment: `PDI_SHIPSCOPE_URL`, `PDI_SHIPSCOPE_TOKEN`, `PDI_SHIPSCOPE_SIGNING_SECRET`.

The connection is `pending` until both sides have proven it, then `connected`: pdi has used its token on the service
API (it reads `GET /api/service/v1/connection`), and ShipScope has reached pdi, by an event delivered with a 2xx or by
a signed ping, `GET <receiverUrl>/events/shipscope` with `X-ShipScope-Event: ping` and
`X-ShipScope-Signature: v1=HMAC-SHA256(secret, "<timestamp>.")` (empty body). The worker pings hourly, Test pings at
once. It is `degraded` when the last contact with pdi failed and the last success is older than an hour, or when pdi
has not read ShipScope for 14 days. `DELETE` revokes the token, removes the subscription with what waits for it and
marks the connection `disconnected`. Connecting and disconnecting are in the settings activity. The pdi layer's data
(work items and release plans read from the repos, the events' state) stays 30 days after a disconnect, so connecting
again keeps it; then the daily cleanup removes it and the repos' changes folders are read anew after the next
connection. Jira's release lines and the `Flag:` commit links belong to the core and stay.

The pdi layer (changes from a repo, the release plan, outgoing events, the service API, the lead time from the intent)
works only for a connected workspace (design-docs/PDI-GATE-PLAN.pl.md). While the connection is `pending` the service
API and events already work, so pdi can prove it; without any connection the service API answers 404 (except
`/connection`), no events are queued and repos' changes folders are not read. Workspaces that used these features
before the gate got a `pending` connection when the worker first started with it.

## Service API

Other services (pdi's trace graph and outcome review, tf's control bands, a CI script) read one workspace with a
service token: an admin creates it in Settings → General, "Service tokens" (`POST /tenants/:tenantId/service-tokens`
`{ name, lifetimeDays }`, default 365 days, `null` = no end, at most 10). The token (`shps_…`) is shown once; only its
SHA-256 is stored (migration `040`, `service_tokens`, RLS); creating and revoking it is in the settings activity.
Read only; 60 requests at once, then one a second per token (429 + `Retry-After`).

```
GET /api/service/v1/items/:key                     Authorization: Bearer shps_…
→ { key, title, type, source: "jira"|"repo", envs: { test|qa|prod: { status, uncertain, mismatch } },
    firstProdAt, releasedOnProd }
GET /api/service/v1/metrics?from=2026-10-01&to=2026-10-31&format=json|csv
→ { environment: "prod", from, to, days: [{ date, deployments, failedDeployments, rollbacks,
    leadTimeDaysMedian, leadTimeCount }] }
GET /api/service/v1/flow?from=2026-10-01&to=2026-10-31
→ { from, to, items: [{ key, kind: "task"|"change"|"issue", parentKey, firstCommitAt, firstProdAt, flowDays }],
    changes: [{ key, tasks, startedAt, deliveredAt, flowDays }],
    summary: { itemFlowDaysMedian, itemCount, changeFlowDaysMedian, changeCount, tasksPerChangeMedian } }
GET /api/service/v1/changes
→ { changes: [{ key, title, status, problem, source, sourceReportedAt, intentCreated, subtasks, envs, firstProdAt,
    releasedOnProd, tasks: [{ key, title, status, prod, releasedOnProd }] }] }
GET /api/service/v1/release-plan
→ { mode: "jira"|"repo", groups: [{ key, title, mvp, outcome, mvpReleased, problems, lines: [{ id, name, released,
    onProdCount, items: [{ key, title, prod, onProd }] }], flags: [flagPlanStatus()] }] }
GET /api/service/v1/flags
→ { flags: [{ key, description, kind, itemKeys, services, prod: { state, percent, changedAt } | null,
    envs: { env: { service: { state, rollout, changedAt, sourceName } } }, freshness, blastRadius, stale }] }
GET /api/service/v1/connection
→ { workspace: { id, name }, pdi: { state: "none"|"pending"|"connected"|"degraded"|"disconnected", receiverUrl } }
GET /api/service/v1/environments
→ { services: [{ name, serviceType, flagCoverage, envs: { test|qa|prod: null | { version, deployedAt, commitUrl,
    deployedBy, rollback, drift: null | { comparedWith, files, paths, unknown, commitsBehind } } } }] }
```

`flow` (G3 step 1, design-docs/G3-FLOW-TIME-PLAN.pl.md) is each item's first commit (the earliest author date the
deployment sync saw for its key, stored from migration `048` on) to its first PROD deployment, for the items that first
reached PROD in the range, and the repo changes delivered in it (every slice but dropped ones on PROD: the first commit
of any slice to the last one on PROD); the range follows `/metrics`. tf and pdi calibrate the automatic forecast (slices
× flow time) with it.
`connection` names the token's workspace and its pdi connection; pdi reads it when it starts and daily. The changes,
release-plan, flags and environments routes (K-1) are what the dashboard shows, read by the ShipScope MCP server for Claude
([`adapters/mcp/`](../adapters/mcp/README.md)): the changes from the repos with their tasks, the Release plan tab
(`releasePlanModel()`), the flags panel (`flagProdExposure()`, `flagBlastRadius()`, `flagStaleWarning()`) and each
service's latest successful deployment per environment (`currentVersion()`) with its drift.

`status` is the dashboard's pill for that environment (`none`, `deployed`, `released`, `partial`,
`deployed_code_only`), computed by the dashboard's own `docs/app-*.js` on the server (`lib/release-status.js`). An
item is a Jira issue (its newest synced copy) or a change/task from a repo's `docs/project/changes`. Metrics are per
UTC day for PROD over at most 400 days (default the last 90): successful and failed deployments, rollbacks, and the
median days from a Jira issue's resolution to its first PROD deployment for the issues that reached PROD that day.
Drift is not in the series: ShipScope keeps only its current state. The CSV has the header
`date,deployments,failed_deployments,rollbacks,lead_time_days_median,lead_time_count` and feeds tf's control bands
as is: `control_band.py metrics.csv --column rollbacks --baseline 30 --side upper`.

## Suite connections summary

With `SUITE_CONNECTIONS_SECRET` set on the web service (32+ characters, `openssl rand -hex 32`, the same value in the
suite's Admin Console), `GET /api/suite/connections?organization=<alias>` answers the suite contract's
`connections-summary` (since 0.29.0, pinned as `schemas/connections-summary.v0.48.0.schema.json`; `lib/suite-connections.js`,
`routes/suite.js`). Without the variable the route does not exist: ShipScope owns its connections and works alone, the
answer is a suite add-on (decision DS2). No session; the request carries `X-DI-Timestamp` (Unix seconds, within 5
minutes) and `X-DI-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<path with query, exactly as sent>")>`, compared
in constant time (401 otherwise, checked before the parameters); `organization` must match `^[a-z0-9][a-z0-9-]{0,62}$`
(400). Requests are limited per client address (30, then one every 2 s; 429 + `Retry-After`).

```
GET /api/suite/connections?organization=acme
→ { app: "di-release", organization: "acme", generated_at: "2026-12-01T10:00:00Z", connections: [
    { tool: "github", state: "connected"|"error", scope: { count, unit: "repositories" }, connected_by, connected_at,
      last_fetch_at, error, places },
    { tool: "jira", state: "connected"|"error"|"expired", scope: { count, unit: "boards" }, ... } ] }
```

The workspaces are those with `tenants.suite_organization = organization` (none: `connections: []`); each one's
installations, tracked repos, Jira connection and boards are read inside its own `withScope()`. Per tool: the worst
state (`expired` > `error` > `connected`), the summed scope, who connected first and when, the latest successful sync
(`last_fetch_at`), and `places` = how many of the workspaces have it; a tool this server is set up for that no linked
workspace has is `not_connected` with `places: 0`. GitHub is `error` when a tracked repo's last sync failed; a rate limit
pauses syncs on its own and is not reported. Jira is `expired` when its grant was revoked or its token cannot be read
(ShipScope's own message), `error` for any other recorded failure. Errors are fixed phrases, never the stored text,
which can quote GitHub or Atlassian; no token, installation id, address, e-mail or workspace id is in the answer.
`app` is `SUITE_CLIENT_ID` (default `di-release`).

## The suite's app switcher

With the suite sign-in set up (`SUITE_ISSUER`, `SUITE_CLIENT_SECRET`), the dashboard and settings show the suite's
grid menu (the one DI Decision has) to people who signed in through the suite, in a workspace linked to a suite
organization. The list comes from the identity service, `GET <issuer origin>/api/suite/applications?organization=&sub=`
with a client_credentials token of the `SUITE_CLIENT_ID` client (default `di-release`), whose service account needs the
role `di-identity:applications-reader` (di-identity's `configure` gives it to the suite's confidential clients). Nothing
else to set. When the identity service cannot answer, the page shows no menu and the web service logs
`suite applications list unavailable` with the reason (never a token). The look is the pinned copy in `docs/design/`
(`components.css`, which every page imports, and the marks at `/ui/mark-<id>.svg`).

## Running locally

One command, from the repo root or from `server/` (needs Node 20+ and Docker running):

```bash
npm run dev
```

It installs the dependencies (`npm ci`), creates `server/.env` from `.env.example`, starts Postgres in Docker
(container and volume `shipscope-dev-pg`, port 54329), creates the database `shipscope` owned by a non-superuser
role `shipscope_app` (as on Render, so Row-Level Security really applies), applies the migrations, starts the Web
Service and the worker, and prints the address to open (`http://localhost:3000/`). Ctrl+C stops both; the database
keeps running (`docker stop shipscope-dev-pg`). If `server/.env` already points `DATABASE_URL` at another database
(e.g. `localhost:5432` from the earlier manual setup), that one is used: a stopped `shipscope-pg` container from that
setup is started; when that setup's default address has nothing behind it and no such container exists, the script
switches `server/.env` to the database it manages. Any other address that doesn't answer is reported. Delete the
`DATABASE_URL` line to switch to the managed database (a new, empty one) yourself.

**Mock data:** `npm run dev:mock` does the same, but every workspace's dashboard shows the built-in sample data
(the set `docs/index.html` shows over `file://`, badge "Mock") instead of its own, so dashboard changes can be checked
against every visual state without real repositories or Jira. Sign-in, workspaces and settings stay real. It sets
`SHIPSCOPE_MOCK_DATA=1`, which the server refuses unless `PUBLIC_BASE_URL` is localhost.

**`TOKEN_ENCRYPTION_KEY`.** When `server/.env` has none, `npm run dev` writes one (32 random bytes, base64) and says
so (`Created TOKEN_ENCRYPTION_KEY in server/.env`); an existing value is never replaced. It seals the workspace's
secrets (pdi's signing secret, endpoint tokens, Jira tokens), so connecting pdi, endpoint flags and outgoing events
work locally. On its own it does not turn Jira on (that needs `ATLASSIAN_CLIENT_ID`/`_SECRET` too). Keep it: secrets
sealed with it cannot be read with another.

**Local mode and pdi on the same machine** (design-docs/LOCAL-PDI-PLAN.pl.md). When `PUBLIC_BASE_URL` is
`http://localhost[:port]` or `http://127.0.0.1[:port]` and `NODE_ENV` is not `production` (what `npm run dev` sets), the
web service and the worker start in local mode and log `Local mode (PUBLIC_BASE_URL is http://localhost): …`. It is
decided once at start (`lib/local-mode.js`, `localModeEnabled()`) and allows one thing: the connection with pdi
(Settings → Integrations → pdi: Connect, its event subscription, event deliveries, the ping and Test) may use a
receiver at `localhost`, `127.0.0.1` or `[::1]`, over http or https, on any port, e.g. pdi-receiver at
`http://127.0.0.1:8787`, without a tunnel. ShipScope connects to the loopback address itself (`localhost` →
`127.0.0.1`, no DNS), follows no redirects and keeps the time and size limits. Everything else keeps the rules of
"Calls to customers' addresses", in local mode too: private networks (10/8, 172.16/12, 192.168/16, …), other loopback
addresses (`127.0.0.2`), names that resolve to loopback, http or another port on a public host, flag endpoint sources
and other event subscriptions.

**Connecting pdi without the browser** (local mode only, for pdi's `sdlc up`): after someone has signed in and created a
workspace, `npm run pdi:local --prefix server -- connect [--receiver http://127.0.0.1:8787] [--replace]` (or `node
server/scripts/local-pdi.js …`) does what Settings → Integrations → pdi → Connect does, as the oldest workspace's first
admin, and prints `{ workspace, connection, env }` as JSON on stdout, `env` being the three `PDI_SHIPSCOPE_*` values
(once; `--replace` disconnects first and gives new ones). `… test` pings the receiver like Test and prints the state.
`… track --repo <owner/name> [--flags '{"file":"config/flags.{env}.json"}']` is Track repository for a repo of
an installation already linked to the workspace (installing the GitHub App stays a click in the browser), plus, with
`--flags`, a build source read from that repo's code (the JSON is its `code` config, checked by `checkCodeConfig()`);
both idempotent; it prints `{ workspace, repo, flagSource }`. Exit codes: 0 done, 2 refused, 3 no workspace yet, 4
already connected, 5 the App is not installed on the repo's account or cannot see the repo. It reads `server/.env` like
`npm run dev`; outside local mode it refuses before touching the database.

**First run: the GitHub App.** Signing in needs a GitHub App. When `server/.env` has none, `npm run dev` first
prints a link to a local page with one button; GitHub then creates a private App for this server from a manifest
(callback `http://localhost:3000/auth/github/callback`, setup URL `/github/setup` with redirect on update,
read-only Metadata, Deployments, Contents and Actions, webhook inactive) and the script saves its five
`GITHUB_APP_*` values to `server/.env`. Set `SHIPSCOPE_DEV_GITHUB_ORG=<org>` (environment or `server/.env`) to create
it under an organization instead of your account; a private App can only be installed on the account that owns it.
To use an App you already have, fill `GITHUB_APP_CLIENT_ID`/`_SECRET` (and `GITHUB_APP_ID`/`_SLUG`/`_PRIVATE_KEY` for
repo connections) in `server/.env` yourself. The deployed environment needs its own App; settings in
[SETUP.pl.md](SETUP.pl.md) (Polish).

**Jira** is optional: create an Atlassian OAuth 2.0 (3LO) app (callback `http://localhost:3000/auth/atlassian/callback`, scopes
in [SETUP.pl.md](SETUP.pl.md))
and put `ATLASSIAN_CLIENT_ID` and `ATLASSIAN_CLIENT_SECRET` into `server/.env` (`TOKEN_ENCRYPTION_KEY` is already
there, see above), then restart `npm run dev`.

After signing in you land on `/start` (the first-run wizard, which creates a workspace) until you have one, and on its dashboard
(`/t/<tenantId>/`) afterwards; configuration is on `/t/<tenantId>/settings`. A manual test checklist for everything
that needs real GitHub, Atlassian and Render accounts is in [TESTY-RECZNE.pl.md](TESTY-RECZNE.pl.md) (Polish).

Separate commands, for when you run the pieces yourself: `npm start` (Web Service, env from the process),
`npm run worker` (heartbeat, deployment and Jira sync when configured, daily retention cleanup), `npm run migrate`
(pending `migrations/*.sql`).

## Testing

`npm test` runs this directory's `node:test` suite. Unit tests (mocked pool, mocked GitHub via an injected
`fetch`, Fastify's `app.inject()` — no network, no credentials) always run. The real-Postgres tests
(`migrate`, `tenants`, `rls`, `auth-flow`, `invitations`, `github`, `deployments`, `dashboard`) are skipped unless `TEST_DATABASE_URL` is set:

```bash
docker run -d --name shipscope-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
ADMIN_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres node scripts/setup-test-db.js
TEST_DATABASE_URL=postgres://shipscope_app:shipscope_app@localhost:5432/postgres npm test
```

`setup-test-db.js` idempotently creates a non-superuser `shipscope_app` role. Tests run as this role (not
the container's superuser) so `FORCE ROW LEVEL SECURITY` is genuinely exercised, the same way Render's
single app role experiences it in production. Each test file gets its own ephemeral schema (migrated fresh,
dropped on teardown), so test files can run in parallel. CI (`.github/workflows/server-test.yml`) does the
same against a `postgres:16-alpine` service container. `auth-flow.test.js` drives the whole sign-in flow
against a fake GitHub, so CI needs no GitHub credentials; `github.test.js` does the same for the App flow, with a
generated key pair whose public half the fake GitHub uses to verify every App JWT.

## Deployment

Declared as a Render Blueprint in `@render.yaml` at the repo root: the Web Service, the Background Worker and the
Postgres database. Step-by-step setup (in Polish): `SETUP.pl.md`, section 6.

- **Both services build and start from the repo root** (`npm ci --prefix server`, `node server/web.js` /
  `node server/worker.js`), not with `rootDir: server`: Render makes files outside a service's root directory
  unavailable at build and run time, and the Web Service serves the dashboard and settings pages from `docs/`
  (read from `../docs`, override with `DASHBOARD_DIR`). `buildFilter` limits auto-deploys to `server/**` (plus the
  dashboard's own `docs/*.{html,css,js,svg}` for the web service), so data commits never redeploy.
- **Migrations run before every deploy** (`preDeployCommand: node server/scripts/migrate.js` on both services).
  `lib/migrate.js` holds a Postgres advisory lock, so the two services' pre-deploys never apply a file twice; a
  migration that fails stops that deploy and the previous version keeps serving. Migrations are forward-only.
- **Configuration**: every secret is `sync: false` (Render asks for it; it never comes from the file). The Web
  Service refuses to start without `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and `PUBLIC_BASE_URL` (or with
  only some of a group: `GITHUB_APP_ID`/`SLUG`/`PRIVATE_KEY`, `ATLASSIAN_*`/`TOKEN_ENCRYPTION_KEY`). For instant
  updates set `GITHUB_APP_WEBHOOK_SECRET` (web) and `PUBLIC_BASE_URL` on the worker too (it registers the Jira
  webhooks). `server/test/render-blueprint.test.js` checks the file against the code: no `rootDir`, the commands,
  the build filter, every variable the config reads declared on the service that reads it, secrets never inline.
- **Health**: `GET /health` (Render's health check, also reports the version), `GET /health/db` and
  `GET /health/worker` (below).

### Running with Docker Compose

The same processes for any host that runs containers (one machine, a cloud VM, or as the base for a managed
container service): `Dockerfile` at the repo root builds one image for both (`node server/web.js` by default,
`node server/worker.js` for the worker), and `compose.yaml` runs Postgres, the migrations once, the web service and
the worker.

```bash
cp deploy/compose.env.example .env                 # fill in; never committed
cp deploy/compose.worker.env.example .env.worker   # SECRETS_PRIVATE_KEY, only with SECRETS_PUBLIC_KEY in .env
docker compose up -d --build
```

- **Row-Level Security**: `deploy/postgres-init.sql` creates the app's own non-superuser role `shipscope_app`
  (password `SHIPSCOPE_DB_PASSWORD`) that owns the `shipscope` database, as on Render and in `npm run dev`; the
  superuser (`POSTGRES_PASSWORD`) stays inside the database container.
- **Migrations**: the one-shot `migrate` service runs `server/scripts/migrate.js` before `web` and `worker` start
  (render.yaml's `preDeployCommand`); a failed migration stops there. `docker compose up -d` again applies only new
  files.
- **Secrets**: `.env` is read by both services; `.env.worker` (the private sealing key) only by the worker, so the
  web service cannot read customers' endpoint tokens back (below). `migrate` gets only `DATABASE_URL`.
- **Network**: the web port is published on `127.0.0.1` only (`SHIPSCOPE_PORT`, default 3000); a TLS proxy in front
  is the public address, and `PUBLIC_BASE_URL` is that https URL.
- `server/test/container.test.js` checks the image and compose file against `render.yaml` and the code;
  `server-test.yml` builds the image on every PR that touches them.
- **Published image**: after `verify` passes on main, the Release workflow's `image` job builds it once, runs a smoke
  test (migrations and `/health` against a real Postgres) and pushes `ghcr.io/dbqm45/evdt-service-shipscope` as
  `:latest`, `:sha-<commit>` and, for a new version, `:X.Y.Z`. A host pulls it instead of building
  (`dbqm45/di-deploy`). Backups are the host's job (`KOPIE.pl.md`
  describes Render's; on one machine a daily `pg_dump` of `shipscope` off the machine).

## Deleting a suite organization

Only the suite's operator, from the command line (no route does), in the order of dbqm45/pdi
`docs/plan-usuwanie-organizacji.md`: DI Identity's `org freeze <alias>` first (no sign-in carries the organization any
more), then this, then DI Identity's `org delete <alias>`. In the worker's container, which alone opens sealed Jira
tokens:

```bash
node server/scripts/delete-organization.js acme --dry-run          # counts only
node server/scripts/delete-organization.js acme --confirm acme
```

It deletes the workspace whose `suite_organization` is the alias, as `DELETE /tenants/:tenantId` does (its Jira
webhook on Atlassian's side first, best effort, then every table by the cascade from `tenants`), without the admin
check, and then the people who signed in through the suite (`users.suite_sub`) and were its members, when no other
workspace has them; their sessions go with them. GitHub accounts stay, and so does the GitHub App on GitHub:
uninstalling it is the company's step. It prints one JSON line of counts (no names or data), refuses the default
organization (`SUITE_ORGANIZATION` must be set) and may run again: once done it finds nothing left. Exit codes: 0 done,
2 refused.

## Rotating TOKEN_ENCRYPTION_KEY

The operator's guide to every key (what it protects, first setup, rotation, troubleshooting) is
[SEKRETY.pl.md](SEKRETY.pl.md).

`TOKEN_ENCRYPTION_KEY` seals every stored customer secret: Jira refresh tokens, endpoint tokens and each workspace's
signing secret (`lib/secret-box.js`). Sealed values carry the id of the key that sealed them (a hash, never the key),
so a key can be replaced without anyone reconnecting:

1. Generate a new key (`openssl rand -base64 32`).
2. On **both** services set `TOKEN_ENCRYPTION_KEY` to the new key and `TOKEN_ENCRYPTION_KEY_PREVIOUS` to the old one
   (several old keys: comma separated, newest first). Deploy. Everything stays readable.
3. The worker's `secrets` job runs at start and daily (`lib/secret-rotation.js`): it seals every value sealed with an
   older key again with the new one. Its log line says `… 0 still on an older key` when it is done.
4. Remove `TOKEN_ENCRYPTION_KEY_PREVIOUS` from both services and deploy.

A value no key opens (the old key was dropped too early) is counted as `unreadable` and left alone: the Jira
connection or the endpoint token then has to be entered again. A workspace's signing secret does not change with the
key: it is stored the first time it is needed, from the value earlier versions derived from the oldest key.

## Customer tokens only the worker can read

With a sealing key pair configured, a customer's endpoint token and the Jira refresh token are sealed with a public key
the Web Service holds and opened only with the private key the worker alone holds (`lib/sealed-box.js`, X25519 +
AES-256-GCM). A leak of the Web Service (its environment, its memory, a request it makes) then exposes no stored token;
at most a Jira access token that expires within the hour.

1. `npm run sealing-keys --prefix server` prints a pair.
2. Set `SECRETS_PUBLIC_KEY` on **both** services and `SECRETS_PRIVATE_KEY` on the **worker only** (`render.yaml`
   declares the private key nowhere else). Deploy. The worker refuses to start with a private key that does not match.
3. The worker's `secrets` job moves every endpoint and Jira token sealed with `TOKEN_ENCRYPTION_KEY` to the pair.

"Test" with a stored token then runs on the worker: Settings queues it (`202`, `endpoint_tests`, `sync_requests`
`endpoint-test`), the worker runs queued tests every 2 seconds and Settings shows the result. A typed token is still
tested at once. To rotate the pair, put the new pair in place and the old private key in
`SECRETS_PRIVATE_KEY_PREVIOUS` on the worker; remove it once the `secrets` job reports nothing left on an older key.
When Settings needs Jira (boards, fields, "Sync now", disconnecting), the Web Service asks the worker for an access
token (`sync_requests` `jira-token`); the worker refreshes the grant and leaves a short-lived access token in
`jira_access_grants`, sealed with `TOKEN_ENCRYPTION_KEY`, which the Web Service reuses until it expires. The worker
answers within a second; without an answer in 15 seconds the request fails with 503. Without the pair, tokens are
sealed with `TOKEN_ENCRYPTION_KEY` as before. Signing secrets stay on `TOKEN_ENCRYPTION_KEY` (the Web Service shows
them and signs "Test" requests).

## Monitoring and logs

**Alerting on a stopped worker.** Render's health check only covers the Web Service. Point an uptime monitor (Better
Stack, UptimeRobot or similar, every 1-5 minutes) at `https://<web>/health/worker` and alert on a non-2xx answer;
optionally alert on the word `degraded` too. The worker records each job's last run, last success and last error in
`worker_status` (migration `020`, `lib/worker-status.js`); the web service judges them (`judgeWorker()`). If you change
`SYNC_INTERVAL_MINUTES`, set it on both services.

**Status page and SLOs.** `GET /status` (public HTML in the suite's look, no script, no inline style, `ui/status.css`, no tenant data) and `GET /status.json` show the
worker's components (`judgeWorker()`) now and for the last 90 days, sampled once a minute by the web service into
`status_samples` (migration `035`). Targets, error budget and alert rules: [SLO.pl.md](SLO.pl.md).

**Metrics.** With `METRICS_TOKEN` set on the web service (32+ characters, `openssl rand -hex 32`), `GET /metrics`
answers Prometheus' text format to `Authorization: Bearer <METRICS_TOKEN>` (401 otherwise; without the variable the
route does not exist). Labels are fixed words, never a tenant, key or error text (`lib/metrics.js`):

| Metric | What |
|---|---|
| `shipscope_flag_ingest_messages_total{outcome}` | flag messages this web process answered: `accepted`, `invalid` (400), `unauthorized` (401), `forbidden` (403), `rate_limited` (429), `busy` (503), `error` |
| `shipscope_webhook_deliveries_total{source,outcome}` | GitHub/Jira deliveries `accepted` or `refused` |
| `shipscope_http_responses_total{status_class}` | every answer by `2xx`/`4xx`/`5xx` |
| `shipscope_worker_job_last_run_timestamp_seconds`, `…_last_success_timestamp_seconds`, `…_last_duration_seconds{job}` | each worker job's last run (migration `033`) |
| `shipscope_worker_job_runs_total`, `…_failures_total{job}`, `shipscope_worker_job_failed_tenants{job}` | runs, runs that failed as a whole, tenants whose part of the last run failed |
| `shipscope_sync_queue_pending`, `shipscope_sync_queue_oldest_age_seconds{source}` | the webhook/dashboard/Settings queue |
| `shipscope_flag_sources{origin}`, `shipscope_flag_source_environments{state}`, `shipscope_flag_sources_refused_last_hour` | every tenant's flag sources, counted by the worker's `sources` job every 5 minutes |

The web counters live in memory per process and restart at zero on a deploy (Prometheus' `rate()` handles that);
the worker's come from the database, so any web instance answers the same. Suggested alerts: a job's last success
older than three sync intervals, `rate(shipscope_worker_job_failures_total[1h]) > 0`, a growing
`shipscope_flag_source_environments{state="error"}`, `rate(shipscope_flag_ingest_messages_total{outcome!="accepted"}[15m])`
above the usual.

**Logs.** Both services write one JSON object per line to stdout (`lib/log.js`; the web service through Fastify's
own logger with the same shape), which Render keeps under each service's **Logs** tab. Every line has `time`,
`level`, `service` (`web`/`worker`), `version` and `msg`, plus context:

| Field | Where | Use it to |
|---|---|---|
| `requestId` | every line of one HTTP request; also sent back as `X-Request-Id` (a caller's own is kept) | follow one request a user reports |
| `tenantId`, `userId` | requests under `/tenants/:tenantId/...`, signed-in requests | see everything that happened for one workspace |
| `job`, `durationMs` | worker jobs: `heartbeat`, `deployments`, `jira`, `flags`, `secrets`, `sources`, `webhooks`, `cleanup` | see how long syncs take and which failed |
| `repo`, `installationId`, `retryAt` | per-repo and per-tenant sync lines | find the repo or connection behind a failure |
| `err` (`type`, `message`, `code`, `status`, `stack`) | every logged error | see where it failed |

Levels: `error` (something broke: a job failed, a 500, an unhandled rejection), `warn` (a tenant's sync failed, a
rate limit, a pass with failures), `info` (each request, each job's summary, a refused request with its `reason`),
`debug` (the worker's heartbeats). `LOG_LEVEL` sets the threshold (default `info`). Credentials never reach a line:
fields named like a token, secret, password, cookie or authorization header are replaced by `[redacted]`, and
ingest tokens, GitHub tokens, bearer tokens and OAuth `code`/`state` in messages and URLs are masked. Flag values
and payloads are not logged, only counts.

Useful searches in Render's log view: `"level":"error"`, a `tenantId`, a `requestId` from a user's report,
`"job":"deployments"`, `request refused`.

See `@context/foundation/infrastructure.md`'s "Getting Started" and "Operational Story" sections for the full
deploy/rollback/secrets workflow.
