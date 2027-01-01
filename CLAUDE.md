# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository. It states the rules the code relies on; the
history of how they came about is in git and `CHANGELOG.md`. Related documents:

- `docs/GLOSSARY.md` — terms that have more than one name (component / tracked repo, PI / increment, source / slot).
- `design-docs/REPORT_ARCH.md` — architecture and DDD analysis (2026-10-17, written while the file-based sync was
  still here); `ADR-001` (flags are pushed from outside), `ADR-002` (the three memory policies), `ADR-003`
  (flag sources ShipScope reads itself, state per service, explicit freshness; replaces ADR-001's "never reads");
  `ROADMAP.md` — decided future work, in order; `FEATURES(.pl).md` — undecided ideas; `TODO.md` — technical debt;
  `SECURITY.md` — security decisions (actions pinned to a commit SHA, Dependabot) and the settings still to set by
  hand.
- `FAQ.md` — how each number and badge on the dashboard is computed; `ONBOARDING.md` — setting up a workspace;
  `server/README.md` — routes, security model, local setup; `server/SETUP.pl.md` — setting up a server;
  `server/SEKRETY.pl.md` — the encryption keys (what each is for, first setup, rotation, troubleshooting);
  `server/KOPIE.pl.md` — database backups (Render's PITR and exports, a copy outside Render), restoring, and the
  quarterly restore test with `npm run verify-restore --prefix server` (`lib/restore-check.js`, read only, takes
  `RESTORE_DATABASE_URL`, never `DATABASE_URL`; `server/test/restore-check.test.js`); `server/SLO.pl.md` — the SLOs,
  error budget, alerts and the public status page;
  `RELEASING.md` — versions.

## What this repo is

ShipScope is a deployment / feature-flag / Jira status dashboard, run as a multi-tenant service: the backend in
`server/` (Fastify + Postgres on Render, scoped by `context/foundation/prd.md`) syncs GitHub deployments and Jira
issues per tenant, receives feature flags, and serves the static frontend in `docs/` (`docs/index.html` +
`docs/app-*.js`) at `/t/<tenantId>/` with data from its own API.

The original single-organization **file-based sync** (Node scripts run by GitHub Actions writing
`docs/data/*.json` to a `live` branch served by GitHub Pages) lives only in the original repository,
`circlek-global/evdt-service-shipscope`; it was removed from this one on 2026-10-17. Its deployment, version and
drift rules were ported into `server/lib/`, which is now the only copy here. Opened outside the server (`file://`,
any static file server) the frontend shows the built-in `FALLBACK` sample data and fetches nothing.

**Run it locally:** `npm run dev` (repo root or `server/`; `server/scripts/dev.js`, Node 20+ and Docker). It installs
the server's dependencies, creates `server/.env`, starts Postgres in Docker (`shipscope-dev-pg`, port 54329) with a
database owned by the non-superuser role `shipscope_app` (RLS applies, as on Render), creates a GitHub App on the
first run through GitHub's manifest flow (one click on a local page; the keys go to `server/.env`), applies the
migrations, starts `web.js` and `worker.js`, and prints `http://localhost:3000/`. On Ctrl+C or SIGTERM it exits only once both
have (SIGKILL after 8 s, `stopChildren()`), so none is left behind in its own process group (PRB-8). A `DATABASE_URL` pointing elsewhere is
used as is. When `server/.env` has no `TOKEN_ENCRYPTION_KEY` it writes one (32 random bytes, base64, `encryptionKeyUpdate()`)
and says so; an existing value is never replaced (the key alone does not turn Jira on: `loadAtlassianConfig()` needs
`ATLASSIAN_CLIENT_ID`/`_SECRET`). **Local mode** (`lib/local-mode.js`, `localModeEnabled(env)`, design-docs/LOCAL-PDI-PLAN.pl.md):
`PUBLIC_BASE_URL` `http://localhost[:port]`/`http://127.0.0.1[:port]` outside `NODE_ENV=production`, decided once at
start of `web.js` (`buildApp({ localMode })` → `ctx.localMode`) and `worker.js` (`eventDeliveryTick`/`pdiPingTick`
`{ localMode }`), logged as `LOCAL_MODE_WARNING`; it lets only the connection with pdi reach a receiver on loopback
(e.g. pdi-receiver at `http://127.0.0.1:8787`, no tunnel). `npm run pdi:local --prefix server -- connect|test`
(`server/scripts/local-pdi.js`, `run()`, local mode only, for pdi's `sdlc up`) connects or tests that receiver as the oldest
workspace's first admin without the browser and prints the three `PDI_SHIPSCOPE_*` values as JSON on stdout (exit 3: no
workspace yet, 4: already connected; `--replace`); `track --repo <owner/name> [--flags <code config JSON>]` (pdi's
`sdlc sandbox`, L5) tracks a repo of a linked installation and adds its code flags source, both idempotent (exit 5: the
App cannot see the repo yet) (`server/test/local-pdi.test.js`). Pure helpers are tested in `server/test/dev.test.js`. `npm run dev:mock` (`--mock`) runs the same, but with
`SHIPSCOPE_MOCK_DATA=1`: the dashboard-data and jira-issues routes answer members with the `FALLBACK` sample dataset
(`server/lib/mock-dashboard.js` builds it once by running `docs/app-*.js` in a `vm` sandbox, so there is one copy of
it) and the badge reads "Mock". Sign-in, workspaces and settings stay real; refused unless `PUBLIC_BASE_URL` is
localhost.

## Layout and tooling

- No linter, bundler or TypeScript. Root `package.json` has no dependencies and only exposes scripts:
  `npm run dev`, `npm run dev:mock`, `npm test` (`node --test "test/*.test.js"`), `npm run release`, `npm run lint:commit`,
  `npm run hooks:install`.
- `adapters/flags/` is the flags adapter teams run in their own pipelines (GitHub Action `action.yml` and CLI
  `shipscope-flags.js` over `lib.js`, Node 20+, no dependencies): reads flags from files (JSON, YAML via `yaml.js`, `.properties`,
  `.env`, TypeScript/JavaScript read without running them by `script-objects.js`; objects or lists of flags;
  `{env}` in a pattern + `env-map` for one file per environment) or a URL and posts their state to `POST /api/flags/ingest`. Tested in
  `test/flags-adapter*.test.js` and end to end in `server/test/flags.test.js`.
- `adapters/mcp/` is the ShipScope MCP server for Claude (K-1 of the pdi automation plan, `design-docs/K1-MCP-PLAN.pl.md`;
  `shipscope-mcp.js` stdio over `lib.js`, Node 20+, no dependencies): newline-delimited JSON-RPC 2.0 (`initialize`,
  `tools/list`, `tools/call`, `ping`), six read-only tools over the service API with `SHIPSCOPE_URL` (https, http only
  for localhost, no login) and `SHIPSCOPE_TOKEN` (`shps_…`); arguments checked before any request, refusals as
  `isError` without the token, 30 s and 2 MB per answer. Tested in `test/mcp-adapter.test.js`.
- `scripts/` holds only tooling: the release scripts (`release.js`, `release-notes.js`, `check-commit-message.js`,
  `lib/conventional.js`, `lib/json-file.js`), the module-boundary check and `sync-design.js` (below).
- `docs/design/` is a pinned copy of the suite's look (dbqm45/di-contract `design/`: tokens, `dis-*` components, the
  applications' marks, the state, menu and grid icons, the Inter fonts), never edited here: `scripts/design-pin.json` names the commit,
  `node scripts/sync-design.js sync|check [--source DIR]` copies or compares it (`test/sync-design.test.js`; the Tests
  workflow runs `check`). The look is the suite's, light only (S1 of the redesign): `docs/style.css` starts with
  `@import url("design/tokens.css")`, then `design/components.css` (the shared `dis-*` classes, S2) and Inter's
  `@font-face`, its `:root` maps ShipScope's variables onto the tokens
  (no colour written out there) and never redefines the shared names `--muted`, `--ok`, `--font-mono`; no dark theme,
  no theme switch and no font host. The server serves `tokens.css`, `components.css`, the two woff2 files and
  `marks/di-release.svg` (`DESIGN_FILES`, `STYLE_PATTERN`/`FONT_PATTERN`/`MARK_PATTERN` in `lib/dashboard-assets.js`)
  at `/ui/design/…` and `/t/<tenantId>/design/…`, so the CSP's `font-src 'self'` holds; since S4 `style-src` is
  `'self'` too (below, "Components"). The state icons of `design/icons/` are copied into `STATE_ICONS` (`docs/app-icons.js`,
  `test/app-components.test.js` compares them). The first-run wizard is in the suite's look
  (S3b, below), and so are the pages around signing in (S3c): `lib/auth-pages.js` renders the sign-in page
  (`/auth/login` with the suite: work account first, GitHub second, the suite's marks as a decorative row, no
  Atlassian button) and the refusal page every sign-in failure answers to a browser (`Accept: text/html`; the message
  and "Try again" to `signInUrl()` with the same `returnTo`; any other client keeps the JSON), both without a script and
  on `ui/auth.css`; the invitation page (`ui/invite.html`/`invite.js`, `invitationView()`) uses the same layout, and
  `GET /status` (`lib/status-page.js`) is light only, on `dis-*` pills, the state icons and `ui/status.css`, with no
  inline style.
- `server/` is a separate dependency boundary: its own `package.json`, `node_modules/` (gitignored) and `test/`.
  Root `npm test` never runs `server/test/`. Run `npm install && npm test` inside `server/` (real-Postgres tests need
  `TEST_DATABASE_URL`, see `server/README.md`).
- **Module boundaries** (`scripts/lib/module-boundaries.js`, `node scripts/check-module-boundaries.js`, tested in
  `test/module-boundaries.test.js`): `scripts/` never requires from `server/` and vice versa; `adapters/` requires
  from neither; `server/` may require only the adapter's readers (`adapters/flags/lib.js`); `docs/app-*.js` never
  calls `require()`.
- Workflow actions are pinned to a full commit SHA with `# vX.Y.Z` (`test/workflows.test.js`); Dependabot
  (`.github/dependabot.yml`) bumps them monthly in one PR. Why: `design-docs/SECURITY.md`.
- Workflows: `test.yml` (PR title check + root tests + actionlint in one job; a title edit re-checks only the title, a
  description edit is skipped; actionlint is a release binary checked against a pinned SHA-256, bumped by hand) and `server-test.yml` on PRs (a newer push cancels the older run), `browser-test.yml` (with Postgres) on PRs touching `docs/`,
  `browser-test/`, `server/ui/`, `server/lib/`, `server/routes/`, `server/web.js` or the migrations, `release.yml` on every merge to `main`, whose `verify` job is main's only test run
  (both suites) and gates the tag. Each job bills at least a minute, so small steps share a job.

## Tests — `node:test`, not Jest

- `node:test` + `node:assert` only. No `jest.fn()`/`jest.mock()`/`expect(...)`; use `t.mock.fn()`/`t.mock.method()`
  and `assert.strictEqual`/`deepStrictEqual`/`rejects`. Copy the pattern from an existing test file.
- Root (~230 cases): every `docs/app-*.js`, the flags adapter, the release scripts and the boundary check. Files that touch disk use a
  gitignored `test/.tmp-*` path removed in `after()`.
- Frontend tests load `docs/app-*.js` into a `vm` context with a stub DOM, fixed clock and mocked `fetch`. The stub
  does not parse HTML, so tests assert on generated HTML strings; real layout (row-height equalization, scroll sync)
  is checked in Chromium by `browser-test/` (its own `package.json` with `playwright` and `axe-core` only, `node:test`,
  `docs/index.html` over `file://` with `FALLBACK`; `CHROMIUM_PATH` picks a local browser). Its `accessibility.test.js`
  (S4) serves every dashboard view and the server's sign-in, refused sign-in, invitation and status pages through
  `page.route()` with the real header (`server/lib/content-security-policy.js`) and the server's allowlisted files
  (`lib/dashboard-assets.js`) and renderers (`lib/auth-pages.js`, `lib/status-page.js`, which need no dependency):
  nothing may be blocked by the policy, and axe-core (WCAG 2.0/2.1 A and AA) fails on a `serious` or `critical`
  problem (the rest is printed); the shared part is `axe-check.js`. Its `settings.test.js` (S4b) runs the real server
  (`server/web.js` with `server/test/helpers`' fake GitHub and Atlassian, required from `server/`, on
  `TEST_DATABASE_URL`, else skipped) on a seeded workspace and an empty one and checks the same way every Settings page
  as an admin, `#general`/`#github` as a member, the repository card, the Track repository picker, a token shown once,
  Advanced sources and the wizard's steps 2–4. `test/frontend-load-order.test.js` loads every file in `docs/index.html` order. A view test's
  `FILES` list must include `app-components`.

## Type discipline (plain JavaScript)

- Every exported function gets a JSDoc `@param`/`@returns` stating the shape, not prose
  (`@param {{ tenantId: string, repoFullName: string }} input`).
- Every boundary receiving external input (HTTP bodies, OAuth callbacks, GitHub/Jira webhooks and API responses)
  validates the fields it reads before using them — never trust a third-party shape straight into a database write.
  Prefer `node:assert` or a small runtime check.

## Versioning (`RELEASING.md`)

One SemVer number for the whole application, in `package.json`, `server/package.json` and
`server/package-lock.json` (kept equal, `test/release.test.js`), shown in `GET /health`. Commits and PR titles
follow Conventional Commits (`feat(SHP): ...`; PRs are squash-merged, so the title counts), checked by
the `Tests` workflow (`.github/workflows/test.yml`) and the optional `.githooks/commit-msg`. After each merge to `main`,
`release.yml` runs `scripts/release.js --ci`, commits `chore(release): X.Y.Z` with the versions and a
`CHANGELOG.md`/`CHANGELOG.pl.md` entry, tests that commit, tags `vX.Y.Z` and creates a GitHub Release
(`scripts/release-notes.js`, rules in `scripts/lib/conventional.js`). Never edit the version or a `## [X.Y.Z]`
changelog entry by hand outside a `chore(release)` PR.

## Backend (`server/`)

Deployed to Render per `context/foundation/infrastructure.md`: `render.yaml` builds both the Web Service and the
Background Worker from the repo root (`npm ci --prefix server`, `node server/web.js`), not `rootDir: server`, which
would hide `docs/` from the Web Service. Migrations (`server/migrations/001`–`053`, applied by the hand-rolled
`lib/migrate.js`) run as each service's `preDeployCommand` under an advisory lock (`test/render-blueprint.test.js`).
Outside Render: `Dockerfile` (one image, `server/web.js` by default, `server/worker.js` for the worker) and
`compose.yaml` (Postgres with the non-superuser `shipscope_app` from `deploy/postgres-init.sql`, a one-shot
`migrate`, `web` on `127.0.0.1` only, `worker`; `SECRETS_PRIVATE_KEY` only in the worker's `.env.worker`), kept in
step with `render.yaml` by `server/test/container.test.js`; server/README.md "Running with Docker Compose".
Dependencies, all in `server/package.json`: `pg`, `fastify`, `@fastify/cookie`. Fastify runs with
`removeAdditional: false, coerceTypes: false`: unknown fields and wrong types are a 400, never silently fixed.

**Structure.** `web.js` is bootstrap only (Fastify instance, cookie plugin, the `ERROR_STATUS` table mapping domain
errors to HTTP codes, shared constants) and registers one plugin per area from `server/routes/`: `health`, `auth`,
`tenants`, `invitations`, `github`, `jira`, `flags`, `service` (F5 service API), `dashboard` (dashboard, settings UI,
`/api/features`), `webhooks`, `suite` (only with `SUITE_CONNECTIONS_SECRET`). `server/test/web-routes-characterization.test.js` pins the route table. Business rules live in
`server/lib/`, with pure rules split from I/O: `deployment-logic.js` (vs. `deployment-sync.js`), `jira-model.js`
(rhythms, increments, `planBoardIncrements()`, `buildJiraIndex()`, issue mapping; vs. `jira-sync.js`),
`flags-logic.js` (payload check, `planIngestWrites()`, `pickWinningValues()`, `visibleFlagsMeta()`; vs. `flags.js`).
New rules go into the pure file; the I/O file orchestrates.

**Tenant isolation (RLS).** Every query on an RLS table — the list is `RLS_TABLES` in `lib/scope.js` (memberships,
invitations, github_installations, tracked_repos, deployments, issue_deployments, flag_sources, flag_source_repos, flag_source_envs, ingest_tokens, flags,
flag_values, flag_value_history, jira_connections, jira_boards, jira_pis, jira_issues, audit_events, endpoint_tests, jira_access_grants, release_lines, flag_commit_links, work_items, release_plans, event_subscriptions, event_state, event_outbox, service_tokens, pdi_connections, service_catalogs) — must run inside
`withScope()`, which sets `app.current_tenant_id`/`app.current_user_id` with transaction-local
`set_config(..., true)`. An unscoped read returns zero rows; an unscoped write is an RLS error.
`lib/withscope-guard.js` (`server/test/withscope-guard.test.js`) fails on any `pool.query(...)` in `server/lib/`
that names an RLS table. Every tenant table cascades from `tenants`; `DELETE /tenants/:tenantId` (admin, name typed
back, `deleteTenant()`) relies on it, and `server/test/tenant-delete.test.js` checks every table in `RLS_TABLES` is
emptied. So does the operator's deletion of a suite organization (step 2 of dbqm45/pdi docs/plan-usuwanie-organizacji.md,
`lib/organization-removal.js`, `node server/scripts/delete-organization.js <alias> --dry-run | --confirm <alias>` in the
worker's container): the workspace with that `suite_organization`, its Jira webhook first, no admin check, then its
suite people (`users.suite_sub`) in no other workspace; refuses `SUITE_ORGANIZATION`; GitHub accounts stay. `sync_requests` (webhook, dashboard-refresh and worker-request queue: `github`/`jira`/`flags`/`endpoint-test`/`jira-token`), `worker_status` (migration `020`) and `status_samples` (`035`) are the non-RLS tables; none holds
tenant data.

**Logs and health.** Both services log JSON lines through `lib/log.js` (`createLogger()`, `LOG_LEVEL`; the web
service via Fastify's pino with `loggerOptions()`): `time`, `level`, `service`, `version`, `msg` plus fields, never a
credential (`redact()`, credential-named fields masked) or a flag value. Web request lines carry `requestId` (also
`X-Request-Id`), `tenantId` and `userId`; refusals log their `reason`. Worker jobs run through `runJob()` (outcome,
`durationMs`, `recordRun()` into `worker_status`); the sync modules call `log(msg, { level, tenantId, repo, err })`.
`GET /health/worker` (`lib/worker-status.js`, `judgeWorker()`) answers 503 for a missing heartbeat, a sync without
success for 3 × `SYNC_INTERVAL_MINUTES` + 5 minutes, or an undrained webhook queue; an uptime monitor alerts on it
(`server/README.md`, "Monitoring and logs"). Tested in `server/test/observability.test.js`. `GET /metrics`
(`lib/metrics.js`, only with `METRICS_TOKEN`, bearer, Prometheus text): the web process's in-memory counters (an
`onResponse` hook: ingest outcomes by status, webhook deliveries, status classes) plus `worker_status` (migration
`033`: any job name, `last_duration_ms`, `runs_total`, `failures_total`; `runJob()` passes `durationMs`) and the
worker's `sources` job (`sourcesTick()`, every 5 minutes, `flagSourceHealth()` in `lib/flags.js`: sources by origin,
environments by freshness, refused in the last hour, counts only) (`server/test/metrics.test.js`). The public
`GET /status` (HTML, no script) and `GET /status.json` (`lib/status-page.js`): judgeWorker()'s components now and per
day for 90 days, from `status_samples` (migration `035`, non-RLS, counts per component and day, kept 120 days) that
the web service fills once a minute (`sampleStatus()`, web.js); a day is an outage above 1% `down`
(`server/test/status-page.test.js`). At start both services check once that the flag file parser's thread memory cap applies
(`lib/worker-heap-check.js`, `checkWorkerHeapLimit()`: a probe thread with the parser's `resourceLimits`; a V8 heap
flag in `NODE_OPTIONS` or argv replaces it) and log one warning naming the flag when it does not; never fatal
(`server/test/worker-heap-check.test.js`).

**Features, by PRD requirement:**

- **Sign-in (FR-001)** — the GitHub App's user-authorization flow (`lib/github-oauth.js`), server-side sessions
  (`lib/sessions.js`, only a SHA-256 of the cookie token stored; the GitHub user token is never stored). Beside it,
  with `SUITE_ISSUER`/`SUITE_CLIENT_SECRET` (`loadSuiteConfig()`), the suite's identity service (design-docs/SUITE-LOGIN-PLAN.pl.md,
  ADR 17 in dbqm45/pdi): `lib/suite-oidc.js` (code flow with PKCE, state/nonce/verifier in the `suite_state` cookie, ID
  token RS256 with the issuer's JWKS, `iss`/`aud`/`azp`/`exp`/`nonce`; scope `openid profile organization:*`; the
  `organization` claim read by `readOrganizations()` as an object keyed by alias with each organization's
  `resource_access['di-release'].roles`, or a list of aliases without roles; the top-level `resource_access` is not
  read), a person is a user of their own (migration
  `051`: `users.suite_sub`/`display_name`, GitHub fields null, no e-mail; shown names are
  `COALESCE(github_login, display_name)`, still called `githubLogin`), and `lib/suite-members.js`
  `syncSuiteMemberships()` sets their memberships at each sign-in in the workspaces an admin linked
  (`tenants.suite_organization`, unique, `PUT …/settings { suiteOrganization }`, audited `suite_organization_changed`):
  `suiteRole()` `admin` → admin, `editor`/`viewer` → member, none or another organization → removed, only from the
  roles of that workspace's organization (`suiteRoleIn()`; plan `docs/plan-role-per-organizacja.md` in
  dbqm45/di-identity, step 6) (memberships in
  unlinked workspaces stay), never lowering or removing the last admin. An admin signed in through the suite may turn on `suiteOnly` (step 3,
  migration `052`, `tenants.suite_only`, only with a linked organization, audited `suite_only_changed`; unlinking while on
  is a 409): a `preValidation` hook in `web.js` then refuses a GitHub session (`403`, `refusedBySuiteOnly()` in
  `lib/suite-members.js`) on every route with `:tenantId`, as do `/github/setup` and accepting an invitation; their
  memberships stay, and `/me` lists the workspace with `suiteOnly: true` (`server/test/suite-only.test.js`). Browsers without a session go to `signInUrl()`
  (`/auth/github/login`, or `/auth/login`, a page offering both, when the suite is set up); the dashboard and settings
  send them to `/auth/login` (`server/test/suite-login.test.js`).
  The suite's app switcher (contract 0.38.0, the menu DI Decision has): `lib/suite-apps.js` `createSuiteApps()` asks the
  identity service (the issuer's origin + `/api/suite/applications`, a client_credentials token of the `SUITE_CLIENT_ID`
  service account, which needs the role `di-identity:applications-reader`) for a person's applications in an
  organization, checks the answer against the pinned `schemas/applications.v0.48.0.schema.json` (`json-schema-lite`
  takes a list of types for it), keeps it 5 minutes (a failure 1 minute, logged without a token or value) and never
  throws. `GET /api/tenants/:tenantId/suite-apps` (member) gives the workspace's linked organization's list for a person
  signed in through the suite (`getSessionUser()` returns `suiteSub`), each with `mark` (`/ui/mark-<id>.svg` from
  `docs/design/marks/`), else `{ apps: null }`. `docs/app-switcher.js` (dashboard and settings, `/ui/app-switcher.js`)
  shows it in `#suiteApps` (the top bar) only in API mode; its classes come with `components.css`, which every page
  imports, and the marks through `loadSuiteMarks()` (`server/test/suite-apps.test.js`, `test/app-switcher.test.js`).
- **Tenants and members (FR-002/003)** — `lib/tenants.js`; invitation links (`lib/invitations.js`: one-time hashed
  tokens, single-use claim by conditional `UPDATE`, last-admin guard). `GET /invitations/:token` answers HTML (a
  page with a Join button, `ui/invite.html`) to browsers and JSON to other clients.
- **GitHub App connection (FR-004/006)** — `lib/github-app.js` (App JWT, installation tokens; a GET failing with a
  5xx or a network error, not a timeout, is retried after 2/4/8 s, `RETRY`; writes and rate limits never are),
  `lib/github-connections.js`.
  An installation is linked only after the user's own token shows they can access it (`GET /user/installations` in
  the sign-in callback), never on the `installation_id` of GitHub's setup redirect alone. With a session at that
  callback (a suite person, step 2 of design-docs/SUITE-LOGIN-PLAN.pl.md) the token only proves access: the session
  stays, its user links the installation, and no GitHub user is created (`server/test/suite-github-link.test.js`).
- **Deployment ingestion (FR-005)** — the worker (`worker.js`) runs `lib/deployment-sync.js` and the Jira sync
  every `SYNC_INTERVAL_MINUTES` (default 15) and `lib/retention.js` daily (behind a Postgres advisory lock). The deployment,
  Jira and endpoint-flag passes take no global lock: each tenant is claimed per job (`withTenantClaim()`,
  `lib/tenant-claim.js`, `pg_try_advisory_lock(CLAIM_CLASS[job], hashtext(tenantId))`), so several worker instances
  share them; a tenant held elsewhere is skipped (`busy`), what is due is re-read under the claim, a periodic pass
  leaves out what was attempted after it began, `WORKER_CONCURRENCY` (1–8, default 1) tenants run at a time per job
  (`eachLimited()`), a tick is skipped while the job's previous pass still runs in the process, and endpoint polling
  sends at most 2 requests at a time to one host (`limitPerHost()`) (`server/test/tenant-claim.test.js`,
  `sync-fairness.test.js`, `jira-sync.test.js`, `flag-poll.test.js`). Retention is per tenant
  (`tenants.deployment_retention_days`, default 90, 7–730) and always keeps each repo/environment's latest and latest
  successful deployment; flag changes (`flag_value_history`, `cleanupFlagHistory()`, migration `034`) follow it too,
  keeping each source/flag/environment's latest, and the dashboard reads at most the newest `HISTORY_READ_LIMIT` (5000)
  (`server/test/flag-history-retention.test.js`). Version resolution (`lib/version-resolution.js`: the deployment's `payload`
  (`version` and/or `sha`/`commit`, `payloadVersion()`/`resolvePayloadVersion()`; a GitHub deployment's sha is often
  only the trigger, e.g. main's head) → version file → release → tag → commit message; compares use only a verified
  release/tag or a SHA, stored as `deployments.resolved_ref`; a payload label no ref matches is shown only). A
  version file's or payload's label goes through `matchVersionLabel()`: the tag as written, the `v` prefix toggled, the base `X.Y.Z` tag
  of a suffixed label (`1.4.25-okta`; label kept, tag used), and `latest` = the newest published non-prerelease
  release before the deployment's `created_at` (its tag becomes the label); records synced before the file was set
  are resolved for drift with the repo's real tags and releases. A deploy synced as a bare sha (no version, ref = sha,
  no version file) gets the release/tag its commit was given later, for `BACKFILL_HOURS` (48) (`backfillVersions()`,
  `planVersionBackfill()`, before drift). Drift
  (`lib/env-drift.js` + `lib/tree-diff.js`) is stored per repo in `tracked_repos.drift = { inputs, failed, envs }`,
  recomputed only when a latest successful deploy changed or the last attempt failed; a failed comparison keeps the
  previous value. Per-repo `version_file`/`drift_ignore_paths` are set by an admin
  (`PUT /tenants/:tenantId/github/repos/:repoId/settings`). An admin can read a repo's deployments again from the start
  (`POST …/github/repos/:repoId/resync`, `resyncRepo()`, PRB-19: its `deployments` and `issue_deployments` dropped, cursor
  and drift reset, a `github` sync request queued, audited `repo_resynced`; Settings → GitHub pencil → Sync deployments again). Installation tokens are minted read only
  (`TOKEN_PERMISSIONS` in `lib/github-app.js`: actions, contents, deployments, metadata; on a 422 the subset the
  installation has). `workflowRunUrl` is a status's `log_url` only when `trustedRunUrl()` sees a run of that very
  repository on github.com. `manual` (needs the App's Actions read permission) and
  the creator's display name come from `lib/deployment-people.js`: display-only, cached per tenant per pass, never
  failing the sync.
- **Feature flags** — today pushed from outside, never read by ShipScope (`ADR-001`); `ADR-003` decides the
  next model (flags in code read at the deployed commit, polled endpoints, per-service state, freshness), built in
  the increments of `design-docs/ROADMAP.md`. An admin names the tenant's flag
  sources (kind `build`/`runtime`, priority, the services it covers: `flag_source_repos`, migration `018`;
  `flag_sources.repo_id` keeps the first for older readers) and may declare a repo without flags
  (`tracked_repos.flag_stance`, `PUT …/github/repos/:repoId/flag-stance`); each sends the full state of its flags per
  environment with its own token to `POST /api/flags/ingest` (`schemaVersion: 2`: `off`/`on`/`partial` + rollout,
  the sender's `changedAt`, flags no longer listed are marked removed, an older message never undoes a newer one).
  A key every JavaScript object already has (`__proto__`, `constructor`, `toString`, …, `isReservedKey()` in
  `lib/flags-logic.js`) is refused on ingest, skipped when reading, and not taken from Jira; the adapter refuses it too.
  The ingest is guarded for a shared service: a per-token token bucket (`lib/request-limiter.js`, burst 60 then 1/s,
  429 + `Retry-After`) runs before any database work, and the wait for the per-tenant ingest lock is bounded
  (`lock_timeout` 10 s, then 503 + `Retry-After`); the adapter retries both. Tokens (migration `017`) expire after a
  chosen lifetime (default 365 days, or never; older tokens never) and may be limited to some environments; an
  expired token is a 401 and an out-of-scope message a 403, both noted on the source, and Settings plus the checklist
  warn `TOKEN_WARNING_DAYS` (30) before a source's last token runs out. Instead of a token, a GitHub Actions run may
  send GitHub's OIDC token with `X-ShipScope-Source: <tenantId>/<sourceId>` (migration `032`, `oidc_config`,
  `checkOidcConfig()`/`oidcRefAllowed()`): `lib/github-oidc.js` verifies it (RS256 with GitHub's JWKS only, cached an
  hour, refetched for an unknown key at most every 5 minutes; `iss`, `aud` = `PUBLIC_BASE_URL`, `exp`), and
  `ingestWithOidc()` accepts it only for a push source that covers the run's `repository_id` (a tracked repo) on an
  allowed ref and environment (`server/test/github-oidc.test.js`, `server/test/flags-oidc.test.js`); the adapter's
  `oidc`/`source` inputs ask GitHub for it (`requestIdToken()`), Settings → Sources has the switch (`OidcFields()`).
  The body schema is `server/schemas/flags-ingest.v2.schema.json`, used by the route and served at
  `GET /api/flags/ingest/schema`; the sender's guide (format, where flags live, the adapter, `jq` recipes) is
  `ONBOARDING.md`. Each source keeps its status (migration `016`): the last accepted message's summary
  (`last_ingest_at`/`last_ingest`) and the last refused one's reason (`last_error`/`last_error_at`, recorded by
  `recordIngestError()` after the rollback, schema refusals included via `attachValidation`), shown in Settings and
  the Getting started checklist. Freshness (ADR-003, migration `019`): every write goes through `applyObservations()`
  (`lib/flags.js`, pinned by `server/test/flags-ingest-characterization.test.js`); a complete message stamps
  `flag_source_envs.last_observed_at` for each environment it covers, and `freshnessOf()` (`lib/flags-logic.js`)
  gives `fresh`/`stale`/`error`/`unknown` per source and environment against the source's `stale_after_minutes`
  (default `STALE_AFTER_MINUTES`: runtime a day, build never) and its last refusal. A customer's flags file is read
  only through `parseFlagFile()` (`lib/flag-file-parser.js`): the adapter's readers in a `worker_threads` thread
  (`lib/flag-file-worker.js`, no env, 64 MB, 2 s) behind size/nesting/node/flag limits (`LIMITS`), `.env` and
  `.properties` only with a prefix or a key list, and errors that never carry a value from the file
  (`server/test/flag-file-parser.test.js`). `render.yaml` redeploys both services on `adapters/flags/*.js`.
  Flags in code (migration `021`, `lib/code-flags.js`): a source with `origin: 'code'` (a build source over exactly
  one repo, no token; `code_config` checked by `checkCodeConfig()`: `file` with at most one `{env}`, `envNames`,
  `path`/`valuePath`/`keyField`/`rolloutPath`/`prefix`/`keys`) is read by `refreshCodeFlags()` after each complete
  repo sync (`syncRepo()`, after drift): per environment, the file at the latest successful deployment's resolved ref,
  only when that ref differs from `flag_source_envs.last_ref`, under `lockTenantFlags()`, through
  `applyObservations()` (complete, `changedAt` = the deployment's time). A missing or unreadable file records the
  environment's `last_error` and keeps the flags; a rate limit is rethrown (`server/test/code-flags.test.js`).
  Suggested links (migration `026`, `lib/flag-link-suggestions.js`): flags a reading changes (`changedFlagKeys()`)
  get the Jira keys of the commits between the environment's previous `last_ref` and the new one that touched the file
  (compare ∩ `commits?path=`; none for a rollback) in `flags.suggested_jira_keys` (`planLinkSuggestions()`: never one
  already linked or in `dismissed_jira_keys`, at most 20); `listFlags()` returns `suggestions`, and
  `POST /tenants/:tenantId/flags/:key/suggestions` `{ jiraKey, accept }` links it by hand or dismisses it for good
  (Settings → Flags). A failure there is logged and never fails the reading.
  Every request to an address a customer gives goes through `safeFetch()` (`lib/safe-fetch.js`): https:443, every
  DNS answer public (`forbiddenAddress()`, a `net.BlockList`), the connection pinned to the checked address, no
  redirects, a time limit and a size limit after decompression (`server/test/safe-fetch.test.js`, a local TLS server).
  Its one exception is `loopback: true` (`checkUrl()`/`safeFetch()`), passed as the local mode only for the pdi
  receiver: a host exactly `localhost`/`127.0.0.1`/`::1`, http or https, any port, connected to the loopback address
  without DNS, still no redirects and the same limits; every other address keeps the rules (design-docs/SECURITY.md).
  Flags from an endpoint (migration `023`, `lib/endpoint-flags.js`): a runtime source with `origin: 'endpoint'`,
  `endpoint_config` checked by `checkEndpointConfig()` (`urls` per environment through `checkUrl()`, `format`
  json/yaml else the content type, the file reading fields, `tokenHeader`), the customer's token sealed in
  `endpoint_token_enc` with `endpointTokenAad()` (tenant, source, purpose), never returned (`hasEndpointToken`); with a
  sealing key pair (`loadSealingKeys()`: `SECRETS_PUBLIC_KEY` on both services, `SECRETS_PRIVATE_KEY` on the worker only)
  it is sealed for the worker (`sealEndpointToken()`, `lib/sealed-box.js`, format `p1.`), so the web service cannot read
  it back: "Test" with a stored token is queued (`endpoint_tests`, migration `029`, `202 { pending, testId }`) and run by
  the worker's `endpointTestTick()` every 2 s (`runQueuedEndpointTest()`, `server/test/sealed-secrets.test.js`).
  Requests carry `X-ShipScope-Timestamp`/`X-ShipScope-Signature` (`signatureHeaders()`, HMAC-SHA256 with
  `tenantSigningSecret()`: stored sealed in `tenants.endpoint_signing_secret_enc`, migration `027`, first filled with
  `signingSecret()`, the HKDF value earlier versions derived from the key; `GET …/flag-endpoint-signing`; an admin
  replaces it with `POST …/flag-endpoint-signing/rotate`, `rotateSigningSecret()`, effective at once).
  Secret access is audited (migration `028`, `lib/audit-log.js`, `recordAuditEvent()` in the same transaction):
  the signing secret shown or replaced, an endpoint token set or removed, Jira connected or disconnected, never the
  secret; `GET …/secret-events` (admin), Settings → Sources "Secret activity" (`server/test/secret-audit.test.js`).
  So is every other settings change (migration `031` renamed the table `audit_events`, kinds in `AUDIT_EVENT_KINDS`,
  each with a label in `settings.js`): the workspace created, retention, invitations, members joining, leaving or
  removed, GitHub accounts linked or unlinked, repos tracked, untracked and their settings/environments/flag
  stance/role, flag sources and ingest tokens, a flag's hand-set details and answered suggestions, Jira's site,
  boards, board rhythm and flag convention; the subject names what changed, never a token. `GET …/audit-events`
  (admin, latest 100), Settings → General "Settings activity", reloaded after each admin action
  (`server/test/audit-log.test.js`).
  `refreshEndpointSource()` writes each environment's full state through `applyObservations()` (`changedAt` = now); a
  failure is `recordSourceEnvError()` and keeps the flags. `POST …/flag-endpoint-test` (admin, per-workspace limit)
  returns only parsed flags (`server/test/endpoint-flags.test.js`). Settings → Sources, Read flags from an endpoint
  (`EndpointSourceFields()`: `url_<env>`, path, token header, a password field that is never filled, "remove the stored
  token", interval; Test shows `EndpointTest()`, the signing secret shows once in a `SecretBox`). Polling (migration `024`, `lib/flag-poll.js`
  `pollEndpoints()`): the worker's `flagsTick()` every minute (`FLAGS_LOCK`) reads due sources (`next_poll_at`, at most
  `POLL.perTenantPerTick` per tenant) and schedules the next read with `nextPollAt()` (`pollIntervalMinutes`, default 5,
  min 2, ±10% jitter, doubling backoff to an hour on `poll_failures`); at most `POLL.maxSources` endpoint sources per
  tenant. The dashboard-data route queues a `flags` `sync_requests` row per tenant; `webhookTick()` drains it with
  `onDemand` (not read in the last minute, not failing). `/health/worker` checks `flags` when the key is set
  (`server/test/flag-poll.test.js`).
  Setting one up (`lib/flag-discovery.js`, admin, read only): `GET …/github/repos/:repoId/flag-files` proposes files
  named like flags (`flagFileCandidates()`: json/yaml/ts, outside tests/builds, a file per environment folded into one
  `{env}` template with `envNames`; never `.env`/`.properties`) at the latest prod deployment (else any, else `HEAD`),
  each read as is or under a common path (`flags`, `features`, …); `POST …/flag-preview` reads a config per
  environment at its own deployment. Settings → Sources: Find flags files, Use this, Preview, then Read from code
  (`server/test/flag-discovery.test.js`).
  Sources of one kind fold into the dashboard's `build`/`runtime-be` slot by priority. Flags link to Jira issues
  from four origins merged in `readDashboardFlags()`: the sender's `jira_keys`, hand-set
  `manual_jira_keys`/`manual_description` (`PUT /tenants/:tenantId/flags/:key`, never overwritten by a sender),
  Jira's own, read at sync time by the tenant's `jira_connections.flag_link` convention (a custom field or a label
  prefix, `extractFlagKeys()`), and deployed commits: a `Flag: <key>` trailer (tf talos-story-run, next to
  `Change: TSK-n`) links the flag to the keys of that same commit (`flagLinksFromMessages()` in
  `lib/deployment-logic.js`, stored by the deployment sync in `flag_commit_links`, migration `036`, read by
  `commitLinks()` without the flag's `dismissed_jira_keys`; Settings shows them as `links.commit`, and a commit-linked
  key is no longer a suggestion) (`server/test/flag-commit-links.test.js`). The file-based `schemaVersion: 1` contract was not ported.
- **Jira (FR-007–009)** — connected per tenant through Atlassian OAuth 2.0 (3LO) (`lib/atlassian.js`,
  `lib/jira-connections.js`). Only the refresh token is stored, AES-256-GCM-sealed with the tenant id as associated
  data (`lib/secret-box.js`, key `TOKEN_ENCRYPTION_KEY`; format `v2.<key id>…`, any key of the ring opens it, old keys
  in `TOKEN_ENCRYPTION_KEY_PREVIOUS`, the worker's `secretsTick()` re-seals with the current one, `lib/secret-rotation.js`,
  server/README.md "Rotating TOKEN_ENCRYPTION_KEY"; with the sealing key pair it is sealed for the worker instead,
  `sealRefreshToken()`, and the web service gets access tokens through `accessTokenViaWorker()`: a `jira-token` request
  the worker's `jiraTokenTick()` answers with `handOverAccessToken()` into `jira_access_grants`, migration `030`, cached
  until expiry, `WorkerUnavailableError` = 503, `server/test/jira-worker-tokens.test.js`); access tokens are minted per use under a row lock because
  Atlassian rotates refresh tokens. Issues (`lib/jira-sync.js`) are scoped by the admin's chosen boards
  (company-managed `scrum`, team-managed `simple` or `kanban`): an issue's sprint is the one whose id is on the board
  being synced. Each pass fully re-syncs each board's current increment (plus its issues' Epics); a board's first
  sync also takes the previous one; older increments stay as snapshots. Each board has a rhythm
  (`auto`/`pi`/`sprint`/`release`/`flow`; `release` = the project's fixVersion, `flow` = a calendar month of resolved
  plus in-progress issues; `PUT /tenants/:tenantId/jira/boards/:boardId`) and an optional PI-name template
  (`{pi}`/`{n}`/`*`, compiled to a bounded regex, never a raw one). A sprint not named after a PI is its own
  increment. When boards are in different current increments the index starts with a synthetic `@now` entry
  (`kind: "now"`, `includes`), which `selectedIncrements()`/`incrementLabel()` in `docs/app-model.js` understand.
  The dashboard data carries `jiraBrowseUrl` (the tenant's site + `/browse`, `null` without Jira) for issue links.
  Release lines (G1.3, pdi contract 0.4.0): each issue's line `R1…Rn` (R1 = MVP) by the tenant's
  `jira_connections.release_link` (migration `036`, default `{ type: 'label', prefix: 'release:' }`; `fixVersion` with
  an optional prefix, a text/select `field`, or `none`; `PUT …/jira/release-link`, audited `jira_release_link_changed`,
  Settings → Jira `ReleaseLinkForm()`), read by `extractReleaseLine()` in `lib/jira-model.js` (the lowest of several)
  into the issue's `releaseLine`; the sync keeps `release_lines` (origin `jira`) in step with every issue it read
  (`writeReleaseLines()`) (`server/test/release-lines.test.js`). Repo mode: `<CHG>/release.yaml`, read with the work
  items below, parsed by `parseDocumentFile()` (`lib/flag-file-parser.js`, the flags files' isolated thread and
  limits), validated by `checkReleasePlan()` against `schemas/release-plan.v0.48.0.schema.json` (a 1:1 copy of the suite
  contract's, from tag `contract-v0.48.0` of dbqm45/di-contract, never edited; `lib/json-schema-lite.js` enforces exactly
  the keywords it uses, `KNOWN_KEYWORDS`, follows `$ref` into `$defs`, and the test fails on any other keyword) and `change` = folder, kept in `release_plans` (migration `038`, RLS, cascade from
  `tracked_repos`); a bad file is a `work_items_error`, never an empty plan (`server/test/release-plans.test.js`).
- **Work items from a repo (F1 of the pdi one-flow plan)** — `lib/work-items.js` `refreshWorkItems()`, run by
  `syncRepo()` after the flags in code: the newest commit touching `docs/project/changes` on the default branch
  (`commits?path=…&per_page=1`), compared with `tracked_repos.work_items_ref` (migration `037`; unchanged = one
  request); else its tree and each `<CHG>/intent.md`/`plan.md` (Contents API at that sha, 256 KB, 200 changes), and the
  repo's rows of `work_items` (RLS; `kind` change/task, `parent_key`, cascade from `tracked_repos`) replaced in one
  transaction. Parsing is pure (`lib/work-items-model.js`): `parseFrontMatter()` (tf's simple YAML), `checkHeader()`
  (`change` = folder, `source`/`tasks` keys), the title = intent's first `# ` heading, `intentProblem()` = its
  `## Problem` section as one line (≤ 600, without tf's `<…>` placeholders; `work_items.problem`, migration `041`,
  `WORK_ITEMS_VERSION` 2; a change's `problem` in `workItemIssues()`), the header's `created` and
  `source_reported_at` (pdi contract 0.5.0; only `YYYY-MM-DD`, migrations `042`/`043`; a
  change's `intentCreated`, `sourceKey`, `sourceReportedAt`), `planTasks()` (the table row whose key column holds the
  task, its title column — tf's `Wartość`, or `Tytuł`/`Title` — and `Status`; else the first other line naming it:
  list text; a task.schema.json status; `dropped` left out; `WORK_ITEMS_VERSION` 5). A bad file is recorded
  in `tracked_repos.work_items_error` (Settings → GitHub, "changes folder: N problems") and only its change is left
  out; a GitHub failure keeps the stored items; a rate limit is rethrown. `tracked_repos.work_items_version`
  (`WORK_ITEMS_VERSION`, migration `038`) makes a folder read by an older reader be read again. The dashboard data appends the increment
  `{ pi: '@changes', kind: 'change', label: 'Changes (repo)' }` (`CHANGES_KEY`; `currentPi` when there is no Jira),
  puts the items in `issueStatusIndex` and gives `workItemUrls` (key → the file on GitHub, which `jiraIssueUrl()`
  prefers); `GET …/jira-issues?pi=@changes` answers `workItemIssues()`: a change as an Epic whose `subtaskKeys` are its
  tasks (so a commit naming a task counts for the change), tasks as Stories under it (`server/test/work-items.test.js`,
  `dashboard-contract.test.js`). The ingest's `flags[].itemKeys` (any work item key) is merged with `jiraKeys`.
- **Outgoing events (G1.5)** — `lib/outgoing-events.js` (migration `039`, three RLS tables): admins subscribe a
  public https address (`checkUrl()`, at most 5, audited `event_subscription_added`/`_removed`;
  `GET/POST/DELETE …/event-subscriptions`, Settings → General `EventSubscriptions()`) to `release.stage_changed`
  and/or `feature.released`. The worker's `eventsTick()` (every 5 minutes, `EVENTS_LOCK`) calls
  `detectReleaseEvents()` per tenant with a subscription: `readDashboardData()` (`buildDashboardData()` without the
  member check) → `releaseGroups()` (`lib/release-status.js`: the real `docs/app-*.js` in a `vm`, so release status
  has one implementation; `render.yaml` redeploys the worker on `docs/app-*.js`) → `planReleaseEvents()`
  (`lib/release-events-model.js`, pure: the first look at a change is its baseline, a planned flag's new stage =
  `release.stage_changed` with the line of its tasks, a line newly `released` = `feature.released` with `release`)
  against `event_state`; each event in the contract's envelope (`eventEnvelope()`) is checked by `checkEvent()`
  against the pinned `schemas/event.v0.48.0.schema.json` before it is queued in `event_outbox`.
  `eventDeliveryTick()` (every minute, `EVENT_DELIVERY_LOCK`) → `deliverEvents()`: a `safeFetch()` POST (its
  `method`/`body` options) with `X-ShipScope-Timestamp`/`-Event`/`-Signature: v1=HMAC-SHA256(workspace signing secret,
  "<timestamp>.<body>")` (`eventSignature()`), retried after 1, 2, 4… minutes up to an hour, given up after 10
  attempts; the subscription keeps `last_error` (`server/test/release-events.test.js`). A row is due once the run's
  `now` (JavaScript, milliseconds) reaches its `next_attempt_at` (Postgres, microseconds) at `now`'s resolution
  (`server/test/pdi-connection.test.js`). Both run only with
  `TOKEN_ENCRYPTION_KEY`.
- **Service API (F5)** — `lib/service-api.js`, `routes/service.js` (migration `040`, `service_tokens`, RLS, read
  through its own policy like `ingest_tokens`: `app.service_token_hash`): admins create read-only tokens per workspace
  (`GET/POST/DELETE …/service-tokens`, `shps_…` shown once, SHA-256 stored, at most 10, default 365 days or no end,
  audited `service_token_created`/`_revoked`; Settings → General `ServiceTokens()`). `GET /api/service/v1/items/:key`
  (a Jira issue's newest copy or a repo work item → `itemStatus()`: `issueStatusForEnv()` per environment,
  `earliestProdDeployedAt()`) and `GET /api/service/v1/metrics?from&to&format=json|csv` (PROD per UTC day:
  deployments, failed, rollbacks, median lead time Done → PROD via `leadTimes()`; ≤ 400 days, default 90; the CSV is
  what tf's `control_band.py` reads; repeated records of one service, ref and outcome within an hour count once,
  `distinctDeployments()` in `lib/metrics-model.js`) run the real `docs/app-*.js` in `lib/release-status.js`'s sandbox. For the MCP
  server (K-1): `GET …/changes` (`workItemIssues()` with `itemStatuses()`, tasks under each change, newest first),
  `…/release-plan` (`releasePlan()` = `releasePlanModel()`), `…/flags` (`flagsView()`: exposure, state per service,
  freshness, `flagBlastRadius()`/`flagStaleWarning()`, so the sandbox also loads `app-technical-flags.js`) and
  `…/environments` (`environmentsView()`: `currentVersion()` per service and environment with its drift). Per-token
  token bucket as for the ingest (`server/test/service-api.test.js`). Flow time (G3 step 1,
  design-docs/G3-FLOW-TIME-PLAN.pl.md): the deployment sync stores each key's earliest commit author date of the
  deployment's commits (`firstCommitDates()` in `lib/deployment-logic.js`) in `issue_deployments.first_commit_at`
  (migration `048`; filled in later, never moved later), and `GET …/flow?from&to` (`serviceFlow()`, the `/metrics`
  range) gives first commit → first PROD per item and per delivered repo change with medians (`flowTimes()`,
  `lib/flow-model.js`, pure; `server/test/flow-model.test.js`).
- **Suite connections summary** (contract 0.48.0, decision DS2) — `lib/suite-connections.js`, `routes/suite.js`:
  `GET /api/suite/connections?organization=<alias>` exists only with `SUITE_CONNECTIONS_SECRET` (≥ 32 chars,
  `loadSuiteConnectionsSecret()`), no session: `X-DI-Timestamp` (±300 s) and `X-DI-Signature: v1=<HMAC-SHA256(secret,
  "<ts>.<path with query as received>")>`, constant time, checked before the parameters (401; bad alias 400; per-address
  limiter, 429). The workspaces with `tenants.suite_organization` = alias (non-RLS), each read in its own `withScope()`;
  per tool (github: installations + tracked repos, error on a repo's `last_sync_error`; jira: connection + boards, `expired`
  on `JIRA_REVOKED_MESSAGE`/`JIRA_UNREADABLE_MESSAGE`, else error) the worst state, summed scope, first connection,
  latest sync, `places`; errors are fixed phrases, never stored text; no tokens, ids, URLs, e-mails. Checked against the
  pinned `schemas/connections-summary.v0.48.0.schema.json` (`server/test/suite-connections.test.js`).
- **Service catalog** (AN4, contract 0.33.0, `lib/service-catalog.js`, pure rules in `lib/service-catalog-model.js`;
  migration `053`, `service_catalogs`, RLS, one per workspace, cascade from `tracked_repos`): an admin chooses a tracked
  repo and a YAML/JSON file in it (`PUT/DELETE …/github/service-catalog`, the contract's `repos[].path` shape, audited
  `service_catalog_set`/`_removed`, Settings → GitHub `ServiceCatalogCard()`); the route queues that repo's sync, and
  `syncRepo()` calls `refreshServiceCatalog()` last: the newest commit touching the file (unchanged = one request), read
  with `parseDocumentFile()`, checked by `checkCatalog()` against the pinned `schemas/service-catalog.v0.48.0.schema.json`
  (a 1:1 copy from tag `contract-v0.48.0`; `json-schema-lite` gained `uniqueItems` for it), the reference rules
  (`referenceProblems()`, as di-contract's and pdi's) and the workspace's `suite_organization` when linked. A bad file
  or a GitHub failure is `service_catalogs.error` and keeps the last good catalog; a catalog of another organization is
  dropped. `servicesOfRepo()` (repos matched case-insensitively, `path` ignored: ShipScope cannot see it in a
  deployment) and `repoRole()`: the one frontend/backend kind among a repo's services wins over `service_role`; both
  kinds = no role (`reason: 'mixed'`), never guessed; a repo the catalog does not name keeps `service_role`. The
  dashboard's `componentsOrder[]` gets that `serviceType` and, for a named repo, `services` (owner and deputy by name
  only, never a suite id), shown in the matrix name's tooltip (`componentTitleText()`); `GET …/github` carries
  `serviceCatalog` and each repo's `catalog`, and the pencil shows the services instead of the Role choice. The owner
  is information, not a permission. Part of the core, not of the pdi layer (`server/test/service-catalog.test.js`).
- **Connection with pdi** (`lib/pdi-connection.js`, migration `044`, `pdi_connections`, RLS; design-docs/PDI-CONNECTION-PLAN.pl.md,
  step 1 of the decision "ShipScope bez pdi i z pdi"): Settings → Integrations → pdi
  (`renderPdi()`); `POST …/pdi-connection { receiverUrl }` (admin, 409 when active; in local mode the receiver may be on
  loopback: `connectPdi({ localMode })`, `pingPdi()`/`testPdiConnection()` and `deliverEvents()` pass `loopback` only for
  the active connection's own subscription) creates in one transaction a
  service token "pdi" (`insertServiceToken()`), an event subscription to `<receiverUrl>/events/shipscope` with its own
  sealed secret (`event_subscriptions.signing_secret_enc`, `subscriptionSigningSecret()`, AAD
  `subscriptionSecretAad()`; re-sealed by `secretsTick()`, tried by the restore check) and the connection; the answer
  carries `PDI_SHIPSCOPE_URL/TOKEN/SIGNING_SECRET` once. State (`judgePdiConnection()`, pure,
  `lib/pdi-connection-model.js`): `none`/`pending`/`connected`/`degraded`/`disconnected` from the token's
  `last_used_at` (pdi reads `GET /api/service/v1/connection`) and the last contact with pdi (a delivered event, or the
  signed ping `GET <receiver>/events/shipscope`, `X-ShipScope-Event: ping`, from the worker's `pdiPingTick()` hourly
  and Settings' Test). `DELETE` revokes the token and the subscription. Audited `pdi_connected`/`pdi_disconnected`
  (`server/test/pdi-connection.test.js`). After a disconnect the pdi layer's data stays `PDI_DATA_KEEP_DAYS` (30;
  `dataKeptUntil` in the state, Settings says so); then the daily retention's `cleanupPdiLayer()` (`lib/retention.js`,
  design-docs/PDI-DATA-RETENTION-PLAN.pl.md, decision D5) removes `work_items`, `release_plans` and `event_state`,
  resets the repos' `work_items_ref`/`_error`/`_version` and stamps `pdi_connections.data_removed_at` (migration
  `047`, cleared by connecting again); Jira's `release_lines` and `flag_commit_links` are the core's and stay
  (`server/test/pdi-data-retention.test.js`).
- **The pdi layer's gate** (step 2, `lib/pdi-layer.js`, design-docs/PDI-GATE-PLAN.pl.md): `pdiLayer()` gives
  `visible` (connected/degraded) and `active` (also pending, so pdi can prove the connection). Without `active`:
  `syncRepo()` skips the work items, `detectReleaseEvents()` queues nothing, and the service API answers 404
  (`withServiceToken()`'s `requirePdi`; `/connection` never requires it). Without `visible`: the dashboard data leaves
  out `workItemUrls`, the `@changes` increment and `releasePlan` lines/plans and carries `capabilities: { pdi }`, which
  `pdiLayerOn()` (`docs/app-core.js`) reads to hide the Release plan tab and the lead time from the intent and report
  (`applyCapabilities()`); Settings hides outgoing events, service tokens, the release-line convention and the changes
  folder's errors. `FALLBACK` shows the layer with `?pdi=1` (`PDI_SAMPLE`). Workspaces that used the layer before get a
  `pending` connection once at worker start (`backfillPdiConnections()`, migration `045`: `receiver_url` may be null)
  (`server/test/pdi-layer.test.js`, `server/test/helpers/pdi.js` `connectPdiForTest()`).
- **The simpler core** (step 4, design-docs/CORE-SIMPLIFY-PLAN.pl.md): Settings → Sources offers one recommended path
  first, a source with a token (or OIDC); reading from code or an endpoint (with Find flags files, Preview and the
  signing secret) sits in a folded `<details class="settings-advanced">` "Advanced sources", open once the workspace
  has such a source or the admin is in the wizard or testing a new endpoint; Getting started's flags step says the
  same. Insights is a workspace setting (migration `046`, `tenants.insights_enabled`, default off; `PUT …/settings
  { insightsEnabled }`, every field optional but at least one, audited `insights_changed`; Settings → General);
  `buildDashboardData()` adds `capabilities.insights`, and `insightsOn()` (`docs/app-core.js`) shows the tab with it
  or with `?insights=1` (`server/test/insights-setting.test.js`).
- **Webhooks** (`lib/webhooks.js`, migration `013`) — `POST /webhooks/github` (HMAC, `GITHUB_APP_WEBHOOK_SECRET`)
  and `POST /webhooks/jira` (HS256 JWT signed with the Atlassian client secret; a token without `exp` is logged as
  `jira webhook token without exp` and accepted unless `JIRA_WEBHOOK_REQUIRE_EXP=1`, since Atlassian does not
  document the claims) only queue a key in `sync_requests`;
  the worker's `webhookTick()` drains it every 30 s with `syncAll({ repoIds })`/`syncAllJira({ keys })` under the
  same per-tenant claims; a request whose tenant was `busy` stays queued. Jira webhooks are registered and refreshed per tenant by `ensureWebhook()` in the Jira sync
  (scope `manage:jira-webhook`, needs an https `PUBLIC_BASE_URL` on the worker); best effort, never failing the sync.
- **Fair syncs across tenants** (migration `015`) — longest-waiting first (`last_attempt_at`), a per-tenant time
  budget per pass (`SYNC_TENANT_BUDGET_SECONDS`, default 120). The deployment cursor never passes unfinished work
  (resolving runs in status order, not id order). A rate limit pauses only that GitHub installation or Jira
  connection (`rate_limited_until`, `lib/rate-limit.js`).
- **Dashboard and settings UI** — the Web Service serves an allowlist of `docs/` files at `/t/<tenantId>/`
  (`lib/dashboard-assets.js`); there `API_TENANT_ID` in `docs/app-data.js` switches `loadData()` to
  `/api/tenants/<tenantId>/dashboard-data` (`lib/dashboard-data.js`, the same `data/*.json` shapes) and never to
  `FALLBACK`. Settings live in `server/ui/` (`settings.html`/`settings.js` at `/t/<tenantId>/settings`, `start.html`
  + `start.js` for the first-run wizard, assets at `/ui/<name>` from an allowlist that also reuses `docs/style.css` and
  `docs/app-html.js`). `settings.js` is a classic script on `html` with pure `render*` pages and `data-action`
  buttons/forms calling the JSON routes (which enforce roles), tested in `server/test/settings-ui.test.js`.
  The first-run wizard (S3b, canvas board "SoftOnboarding"; `start.js`, the same pattern, `server/test/start-ui.test.js`):
  step 1 is signing in; `/start` is step 2 (the sources to read: GitHub required, Jira only with the Atlassian app,
  flags; the workspace's name; Continue = `POST /tenants`, the choice kept in `localStorage` per workspace) and
  `/t/<tenantId>/start` (admins; a member goes to the dashboard, an outsider gets a 404) steps 3 and 4: `#connect`
  installs the GitHub App and tracks repositories (Continue only once one is tracked, or without a GitHub App), connects
  Jira and creates a flag source with a token, shown once; `#invite` makes an invitation link and links the dashboard.
  The install and Jira routes take `?from=start` (else 400): `lib/wizard-return.js` keeps the workspace's id in the
  `wizard_return` cookie and the end of the round trip (`routes/auth.js`, `routes/jira.js`) goes back to
  `/t/<that id>/start` only for that same workspace, else to Settings as before. Settings → Getting started stays. One page
  at a time by hash (`PAGES`, `pageFromHash()`: `#general`, `#members`, `#github`, `#jira`, `#flags`, `#sources`,
  `#pdi`, `#danger` for admins, `#getting-started`; old `#workspace` = General), in the suite's shell like the dashboard
  (`dis-shell`, the menu `renderSidebar()` in `#settingsSidebar`: the workspace, the dashboard's views
  (`RELEASE_VIEWS`, `./#status` …, Release plan only with pdi, Flow metrics only with Insights), the pages by group with
  `dis-count` counts, amber/red when a checklist step waits on the admin or has a problem, and the admins' Setup card;
  the top bar's crumbs end in `pageLabel()`, the tab title is "DI Release — <page>"). GitHub lists installations as cards and tracked repositories as a table; "Track repository"
  opens a picker over every installation's repositories, the pencil opens a row's card (`RepoFlagsCard()` below its
  form): version file, drift, its GitHub environments' map, whether it has flags, and its flags — the sources read
  from its code with each environment's state, or Find flags files / Preview / Read from code for this repo. Admins
  get a Getting started checklist (`onboardingSteps()`); an empty dashboard links to it (`#setupBanner`); the
  menu's Workspace group with `#settingsLink` shows only in API mode. Every page and asset is
  served with `DASHBOARD_HEADERS` (`web.js`), including the Content-Security-Policy of `lib/content-security-policy.js`
  with `script-src 'self'` and `style-src 'self'` (no inline scripts, no `<style>` and no style attribute;
  `server/test/content-security-policy.test.js` checks the sources, `browser-test/accessibility.test.js` and `settings.test.js` the pages).

## Dashboard data (what `GET /api/tenants/:id/dashboard-data` returns)

`lib/dashboard-data.js` keeps the shapes of the file-based `data/*.json` the frontend was written for (pinned by
`server/test/dashboard-contract.test.js`: both syncs against fake APIs, the real routes, the real `docs/app-*.js`
reading it through `loadData()` in a `vm`; `server-test.yml` also runs on `docs/app-*.js` changes for it):
`deployments`, `flagsMeta`, `flagStates`, `flagStateHistory`, `jiraIndex`, `issueStatusIndex`, `issueDeployments`,
`flagStatesByComponent`, `flagFreshness`, `componentsOrder` (the tracked repos), `lastSyncedAt`, `jiraBrowseUrl`,
`workItemUrls` (F1), `releasePlan` (`readReleasePlan()`: `{ mode: 'jira', lines: [{ key, release, title, type, epicKey, epicTitle,
subtaskKeys, blockedByKeys, dependencyBlocked, featureFlags }], plans: [] }`, every item with a line, from its newest
synced copy whatever its increment; `plans` = the repos' release.yaml objects in the contract's shape, their tasks
added to `lines` titled from `work_items`, a planned task winning over a Jira line of the same key, `mode: 'repo'`
when there are plans).
The `FALLBACK` sample data has the same shape.

- **Deployment record**: `component`, environment (`test`/`qa`/`prod`; `environmentFor()`: the repo's
  `tracked_repos.env_map` first — migration `022`, names without case, `skip`, set by
  `PUT …/github/repos/:repoId/environments`, which syncs the repo again from the start when it changes — else
  `mapEnvironment()` by substring, `production` → `prod`, `dev` → `test`, `preprod` never `prod`, a name with `prod`
  and a word of a step before it (`approval`, `gate`, `review`, `dry-run`, …, `needsConfirmation()`, mirrored in
  Settings, which asks to confirm it) skipped until mapped, anything else is skipped; the sync keeps the names it saw in `seen_environments` for Settings), status, `deployedAt`,
  `version`, `relatedIssues` (Jira keys from commit messages in the compare range; the first deploy on an environment reads the newest `FIRST_DEPLOY_COMMITS` (100) commits up to its ref, `firstDeployHistory()`, a non-rate-limit failure falling back to its own commit), `workflowRunUrl`, `durationMs`
  (between the first and last status, ignoring GitHub's `inactive`), `manual`, `commitUrl`, `deployedBy` (display
  name, else login), `rollback: { toRef }` (GitHub's compare with the previous deploy on that env says `behind`), `rolledBackIssues`
  (only on a rollback: the keys of the commits it took off, `compare/<new>...<previous>`, `deployments.rolled_back_issues`,
  migration `049`; that keys' `issue_deployments.rolled_back_at` is set, and cleared by a later deploy naming them),
  `skippedEnv` (only on a successful QA/PROD deploy of a version the stage before never had: no earlier successful
  deploy there with the same ref or label, and a different git tree from that stage's newest; none for a repo that
  never deployed there or when GitHub can't say; `skippedStage()` in `lib/deployment-logic.js`, judged at sync time
  into `deployments.skipped_env`, migration `050`; `SkippedEnvBadge()` in the matrix and the history).
  Each env's latest successful record may carry `driftBehind`: `{ behindEnv, commitCount }` and/or
  `{ untestedIn, untestedCommitCount }` (git history, context only) plus `diff: { files, paths (first 20), ignored }`
  or `diff: { unknown: true }` from the tree comparison, which alone decides whether drift exists. Ignore patterns:
  `dir/` = prefix from the repo root, a pattern with `/` = exact path, a bare name = that file name at any depth,
  `*` = anything but `/`.
- **Flags**: `flagsMeta` key → `{ description, source: 'build'|'runtime-be', jiraKeys[], components[] }`;
  `flagStates` key → env → slot (`build`/`runtime-be`) → `{ enabled, changedAt, changedBy, component }` plus the
  server's `state`/`rollout`; `effectiveFlagState()` prefers `runtime-be`. Per service (ADR-003, read by
  `issueStatusForEnv()`): `flagStatesByComponent` key → env → component → `{ state, rollout, enabled (strictly on),
  changedAt, changedBy, sourceName, kind, overridden[] }` from the sources covering that service (runtime over build,
  then priority, then the later change), and `componentsOrder[].flagCoverage` `tracked`/`none`/`unknown`.
  `flagFreshness` component → env → `{ state, observedAt (the oldest), sources: [{ name, state, observedAt }] }`, the
  worst state of the sources covering it (`freshnessByComponent()`).
- **Jira**: `jiraIndex` = `{ currentPi, pis: [{ pi, file, kind?, includes?, sprints: [{ name, startDate, endDate }] }] }`
  (an "increment" — PI, sprint, release or month — keeps the name `pi` in the data); issues of one increment come from
  `GET /api/tenants/:id/jira-issues`. Issue fields: `key`, `type`, `title`, `pi`, `sprint`, `status`,
  `statusCategory` (`new`/`indeterminate`/`done`), `projectName`, `epicKey`/`epicTitle` (`null` on Epics),
  `impediment` (Jira's Flagged), `subtasks: { done, total }` or `null`, `subtaskKeys` (`[]` without sub-tasks), `blockedByKeys` (every "is blocked by" issue, resolved or not), `priority`, `created`, `resolvedAt`,
  `dependencyBlocked`/`dependencyNote`, `featureFlags`. `issueStatusIndex` maps every key to `{ pi, statusCategory }`.
- **Release status**: an issue links to flags via `jiraKeys` and to deployments via `relatedIssues` (and
  `issueDeployments`, which outlives retention), matched on `issueKeys(issue)` — its key plus `subtaskKeys`, so a
  commit naming only a sub-task counts for the Story (issues synced before the field match on their own key until
  the next sync). A key is on a service and environment now (`keyDeployment()`) when its newest record there names
  it later than any rollback that took it off (`rolledBackIssues`), else by `issueDeployments` without `rolledBackAt`
  (design-docs/ROLLBACK-STATUS-PLAN.pl.md); `earliestProdDeployedAt()` keeps the history. An issue with no deployment of its own and no flag also counts as deployed where every issue in its
  `blockedByKeys` is (`deployedViaBlockers()`, one level, each blocker on its key plus its loaded `subtaskKeys`): a
  bug fixed in a Story's sub-task. `issueStatusForEnv()` (ADR-003) works per service the issue's code reached:
  a service with a linked flag (`issueLinks()`: flags linked to any of `issueKeys(issue)`, so a task's flag gates its
  change, PRB-20) is a gate (all on / all off / else partial, a rollout below 100% included; values from
  `flagStateFor()`: `flagStatesByComponent`, or the legacy slots for data without it), one without is neutral, one
  with a linked flag but not the code makes it partial. It gives `none` / `deployed` (every gate off) / `released`
  (every gate on) / `partial` / `deployed_code_only` (no gate), plus `uncertain`: reached services with
  `flagCoverage: 'unknown'` and gate services whose `flagFreshness` is not `fresh`, each
  `{ component, reason: 'untracked'|'stale'|'error'|'unknown', observedAt }`, shown as a "?" on the pill with
  `doubtText()` in the tooltip and the open row; and `mismatch` ("FE on, BE off"): a gate of a service whose
  `componentsOrder[].serviceType` is `FE` on or partial while one typed `BE` is off or `absent`, each
  `{ frontend, backend, backendGate }`, shown as a red outline and `ICONS.warn` on the pill (`StatusPill({ alert })`)
  with `mismatchText()` in the tooltip and the open row. `serviceType` comes from `tracked_repos.service_role`
  (migration `025`, `PUT …/github/repos/:repoId/role`, Settings → GitHub pencil → Role; null = no warning), unless
  the service catalog names the repo (AN4, below): then its services' kind decides.

## Frontend (`docs/`)

**Files.** Classic `<script>` tags (not ES modules — those do not load over `file://`, which `FALLBACK` needs),
loaded by `docs/index.html` in this order: `app-html`, `app-icons`, `app-switcher` (the suite's app switcher, also on the settings page), `app-core`, `app-components`, `app-data`, `app-model`,
`app-fallback` (the `FALLBACK` sample data, `buildFallbackData()`), `app-product`, `app-technical`, `app-technical-matrix`, `app-technical-timeline`, `app-technical-flags`,
`app-release-notes`, `app-release-plan`, `app-insights`, `app-main` (last; it calls `init()`). They share one global scope. Function
declarations hoist only within one file, so code that *runs* at load time may use only the same or earlier files —
`const FALLBACK = buildFallbackData()` sits in `app-main.js` for that reason. New code goes in the file for its area;
`app-technical.js` keeps the helpers shared by the three `app-technical-*` files.

**Escaping.** `app-html.js` provides the `html` tagged template (and `escapeHtml`): every interpolated value is
escaped unless it is a nested `html` result, a `raw()` constant (every `ICONS` entry and `barsIcon()`/`envBadgeIcon()`
result in `app-icons.js` already is one, so icons go in without `raw()`) or an array of those. All
`innerHTML` code uses `html`. An array of results assigned to `innerHTML` is comma-joined — wrap it as
`` html`${arr}` ``. An already-built fragment interpolated into `html` must be `raw()` or it shows escaped. A plain
`.title =` DOM property is never HTML-parsed and takes the raw string. Commit messages, Jira fields, display names
and workflow inputs are untrusted.

**Components.** `app-components.js` holds the markup: pure PascalCase functions (`Tag`, `StatusPill`, `SummaryCard`,
`EpicHeader`, `DeployCard`, `FlagRow`, `BarRow`, `EmptyState`, …) taking one props object, reading no `state`/DOM,
returning `html`. Views compute data and call them; older view functions (`jiraStatusTagHtml`, `issueRowHtml`,
`renderDeployCard`, …) are thin wrappers. New markup goes there (`test/app-components.test.js`). Every `href` built from
data goes through `ExternalLink`, which links only `isSafeHttpsUrl()` (absolute `https://`, no user info) and shows
anything else as text. No inline `<script>`, `on…=` attributes, `<style>` or `style=` anywhere (the pages'
Content-Security-Policy blocks them): a size from data goes on `data-w` (width in %) or `data-h` (height in px), which
`applySizes()` (`app-html.js`, run on every added node by `watchSizes()`, started by `init()` and `initSettings()`)
sets through the DOM; a colour or a fixed style is a class in `style.css`. A `div`/`span` named by its `title` (icons,
bars) gets `aria-label` and `role="img"` from the tooltip code (`absorbTitle()` in `app-main.js`). Behaviour goes on data attributes handled in `initDelegatedHandlers()` (`data-stop-click`,
`data-close-dialog`). Every `data-*`
the components write is listed with its reader in `test/app-handlers-contract.test.js`, which also clicks the real
handlers and checks the drift button's attributes against `openDriftModal()`'s parameters.

**Data loading.** Under `/t/<tenantId>/` `loadData()` reads the dashboard-data endpoint, then one increment's
issues (`loadJiraIssuesForPi()`); never more than one increment in memory (`state.jiraIssues`, `state.selectedPi`).
Anywhere else it returns `FALLBACK` (badge "Sample") without any request. Jira links: `jiraIssueUrl(key)`
(`app-core.js`) uses `state.jiraBrowseUrl`; `null` (no Jira connected, or the sample data) shows keys unlinked. Pages are
`lang="en"` and dates are British English (`DATE_LOCALE` = `en-GB`: "10 Dec 2026, 14:05", 24 h), Settings too.

**The shell and the menu** (S2 of the suite's redesign, R1). `docs/index.html` is the suite's `dis-shell`: a sidebar
(the "DI Release / ShipScope" tile, the workspace, the views as `a.dis-snav.nav-view[data-view]`, and in API mode the
Workspace group with Settings; folded on a phone by the `#appMenu` checkbox, no script) and one white card with the top
bar (crumbs `#crumbWorkspace` / `#crumbView`, the status badge, `#suiteApps`) and the view's title `#viewTitle`. Views
and their addresses (`VIEWS`, `viewFromHash()`, `showView()` in `app-main.js`): Release status `#status` (product),
Environments `#environments` (tech, the default), Deployment history `#history`, Release plan `#plan` (only with
pdi), Flow metrics `#metrics` (Insights, only when on), Delivery summary `#summary` (notes); a view that is off falls
back to the default (`usableView()`, `settleView()`). The tab title is "DI Release — <view>". The dashboard data's
`workspace` (`{ name, role }`) fills the workspace block and the crumb (`showWorkspace()`). State pills
(`StatusPill`) carry the state's icon before the word (`PILL_STATE`: released ok, deployed progress, partial
waiting, dependency problem, none neutral), the legend too.

**Global controls.** One PI `<select>` (`initGlobalPiSelect()`) beside the view's title serves Release status (Product
view), Delivery summary and Flow metrics (hidden on Environments, Deployment history and Release plan). Options come from `index.json` with the server's `currentPi()` marked; a
change refetches the shard behind a "latest request wins" check, refreshes the Product/Delivery summary filter options
and re-renders. `currentPi()` (the org's active PI) and `state.selectedPi` (what the user browses) are different
things. `#filterSprint` (next to it, shown only on Product view) narrows to "All sprints", the current sprint
(default, "Current sprint (name)", resolved from `index.json` dates for the current PI only; with several active the
newest-started), "Current sprint + unresolved" (`SPRINT_CURRENT_PLUS_UNRESOLVED`: the current sprint plus
older-sprint items of the PI not yet released on prod; offered only when a current sprint exists) or one sprint.
It is a scope control: reapplied on load and PI switch (`refreshSprintSelect()`), not reset by "Clear".
`issuesInSprintScope()` feeds the issue list, the Epic rollup and the summary tiles.
The tiles (`renderProductSummary()`, by `prodStatusBucket()`) count PROD only and say so: "Released to PROD",
"Deployed to PROD (hidden)" (flag off, or no flag), "Partially on PROD", "Not on PROD".

**Product view.** Grouped by Epic (`groupIssuesByEpic()`): an Epic is a header, never a data row; children group by
`epicKey` even when the Epic itself was not synced (header from the child's `epicKey`/`epicTitle`); the rest goes to
"Ungrouped". Groups keep first-encounter order; children sort by `WORK_ITEM_TYPE_ORDER` (Bug, Story, Task; stable),
and the Type filter uses the same order prefixed by Epic. The header shows `epicRollup()` "N/M released to PROD"
(strict `prodStatusBucket() === 'released'`, same as the summary tiles), a "Fully released" tag when all are, an
open-bug icon (`epicHasOpenBug()`), and is scoped by date/sprint, not by Type/Priority. Rows show the Jira key, a
status tag (`jiraStatusTagClass()` by status text: done-ish green, in-flight blue, `Blocked` red; Jira's Flagged
marker folded in as `ICONS.flag`), a sub-task tag, a "Continued in PI-X" badge when `issueStatusIndex` places the
key in another PI (`piContinuationBadge()`), a ghost-flag age (`ghostFlagAge()`: prod `deployed`/`partial` for more
than `GHOST_FLAG_DAYS` = 30 since the later of deploy and last flag change) and per-env pills with plain-language
tooltips (`statusLabelTooltip()`, also in the `.table-legend` row). `#filterHideTasks` hides Tasks; it is an
ordinary filter reset by "Clear" and on PI switch. The `FALLBACK` dataset (`EBO-99001`, `legacyMigrationEnabled`,
deploy `d21` under `EVP-4288`) exercises the ghost-flag and open-bug badges in the `file://` preview, and its BFF
(`flagCoverage: 'unknown'`) and its charger service's stale prod source (`flagFreshness`) the "?" on the issues
whose code reached them; `ocppDeviationBadgeUiEnabled` (on in the back-office frontend on QA) the red "frontend on,
backend off" warning on EBO-16702.

**Technical view** (Environments, S3a after the suite's canvas) and **Deployment history.** Under the view's lead
(`VIEWS[].lead`, `#viewLead`) and its actions (`#techActions`: Compare QA → PROD, Delivery summary): an env card per
stage (`app-technical-matrix.js`, `EnvCardHeader`: chip, last deploy, number of services) with one row per service:
name, version and a note (`was 2.9.0`, `FE on, BE off`, `skipped QA`) and one state pill, `serviceStageState()`: the
newest deployment failed → Failed; the running one is a rollback → Rolled back; else by its flags on that stage
(`componentFlagKeys()`, `flagStateFor()`): all on → Released, all off → Hidden, mixed → Partial, none → Deployed
(no "Deploying": pending deployments are never stored). Then "Drift between stages" (`renderDriftPanel()`):
`stageDriftItems()` from the records' `driftBehind` (Show diff → `openDriftModal()`: the file diff, the Git history
counts and "What this does not show") and `stageFlagMismatches()`, the "FE on, BE off" warnings of every flag-linked
key whatever its increment (`flagLinkedIssues()`; Open flag → `openFlag()`); Compare QA → PROD (`compareQaProd()`)
narrows it, "Show all stages" widens it again. Then "Recent deployments" (`renderRecentDeploys()`, the newest
`RECENT_DEPLOY_COUNT` = 5) and the flags list (`app-technical-flags.js`, every flag's state per stage); the KPI tiles
and the per-card flag lists are gone. Deployment history (`app-technical-timeline.js`) is its own view
(`#view-history`). Rows have `min-height: 64px`; after each render, every component's rows across the three env
cards are snapped to the tallest (no re-measure on resize). The timeline defaults to "Last 90 days"
(`filterDeployRange`, display-only, unrelated to retention); clicking a service's row clears it and opens Deployment
history on that service and stage.
The flags panel uses `issueStatusIndex` for `flagBlastRadius()`/`flagStaleWarning()` (`STALE_FLAG_DAYS` = 60).

**Delivery summary** (always on; the code keeps the old name: `app-release-notes.js`,
`releaseNotes*` ids). Real-PI (`isRealPi`) issues released to users on prod (`issueIsReleasedToProd()`:
`released` or `deployed_code_only`), as `releaseNotesModel()` builds them: increments → sprints (newest first,
`compareVersionDesc`), each split into features and bugs, with the latest first-prod date of its items. No page
header; a toolbar with the Service (applications) and Type filters, then two columns: the sprint list (a card per
sprint: day/month of `lastProdAt`, name, "current", "N items · M bug fixes"; `data-sprint-key`) and the selected
sprint's panel (`selectedNotesSprint`, the newest when unset or filtered out): PROD badge, "Current sprint · last on
prod", four figures (items on prod / released to users = `released` / code deployed, no flag = `deployed_code_only` /
bugs fixed), "Features & improvements" and "Bug fixes". Each item: title (the link), type and key tags, PROD pill
and first prod date (`earliestProdDeployedAt()`, omitted when unknown). A change from a repo with an intent's Problem
(`issue.problem`, F5) is one item, titled and described by its intent, with its released tasks folded in (`tasks`,
listed under it, not on their own; `DeliveryItem({ description, tasks })`, and in the Markdown on the lines below it). "Copy as Markdown" (`data-copy-notes`) puts
`releaseNotesMarkdown()` on the clipboard. A PI switch calls `resetReleaseNotesFilters()`. Unreleased issues are not
shown; empty with fallback stubs.

**Release plan** (G1.3; `app-release-plan.js`, `renderReleasePlan()` into `#releasePlanBody`; the PI and sprint
selectors are hidden there, lines span increments). `releasePlanModel()` (`app-model.js`): repo plans group by change
(lines from `releases`, flags from `flags`), Jira lines of items no plan lists group by Epic; each line R1…Rn lists
its items with `issueStatusForEnv()` on PROD (`StatusPill`), `onProdCount` and `released` (every item
`issueIsReleasedToProd()`, "R1 released"), the group's `mvpReleased`. `flagPlanStatus(planFlag, key)`: the PROD
exposure (`flagProdExposure()`: widest across services, on = 100, off = 0), the last planned stage reached (a `N%`
stage once the rollout is ≥ N, a named stage once on for anyone), `daysInStage` from the value's `changedAt` against
`min_days` (`waiting`/`ready`/`final`/`not_started`), `overdue`/`daysPastRemoveBy` after `remove_by`; without a plan
(Jira mode) `no_plan`. `releasePlanProblems(plan)` lists what breaks a repo plan's consistency (MVP line not among the
lines, a task in several lines, a flag task in no line), shown above its lines, never fixed (tf checks it). Markup: `ReleasePlanGroup`, `ReleaseLineCard`, `ReleasePlanItem`, `ReleasePlanFlag`
(`test/app-release-plan.test.js`). The `FALLBACK` shows the retry-queue Epic's lines and a `CHG-12` plan with a flag
past its remove-by.

**Insights** (a workspace setting, `capabilities.insights`, or `?insights=1` as a preview: `insightsOn()`). Hand-rolled charts over existing data: release status per
sprint on prod (`sprintReleaseStatusBreakdown()`, labels from `sprintLabelFor()`) and lead time Done → prod
(`leadTimeToProdBySprint()`, median days, negative clamped to 0) side by side; release status per priority
(`priorityReleaseStatusBreakdown()`, `PRIORITY_ORDER` = Blocker/Critical/Major/Medium/Minor, issues without one
excluded); stale flags by days on in prod (`staleFlagDaysBreakdown()`); rollbacks and drift per month for the last
12 months (`rollbackDriftByMonth()`). The last two are cross-time, not PI-scoped, so untagged hotfixes still show.
Lead time of repo changes to their first PROD (`leadTimeFrom(field)`, newest 12, median in the legend): from the
intent (`leadTimeFromIntent()`, `#chartIntentLeadTime`) and from the problem report it came from
(`leadTimeFromReport()`, `#chartReportLeadTime`, the PRB key in the tooltip); both read the loaded increment, so they
show changes under "Changes (repo)".
