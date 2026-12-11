# ShipScope FAQ — how is this calculated?

*Polska wersja: [FAQ.pl.md](FAQ.pl.md)*

For each number or badge on the dashboard: where the value comes from, in plain language, with the file or function
that computes it so it can be checked. `README.md` says what ShipScope is; `CLAUDE.md` is the technical reference;
`docs/GLOSSARY.md` explains terms that have more than one name. Settings below means the workspace's Settings page
(`/t/<workspace>/settings`).

## Deployments (Environments and Deployment history)

### How is "rollback" decided?

Each new deployment is compared on GitHub with what was previously live on the same environment (the same
comparison that finds its Jira tickets and builds the commit-range link). If GitHub says the new commit is
**`behind`** — an ancestor of what was already running — the environment moved backward in history, and the
deployment gets a rollback badge naming the commit it went back to. It does not matter whether that was a
deliberate revert or a mistake. For a rollback one more comparison runs, the other way round: the commits the
environment had before and no longer has. Their Jira keys are the issues the rollback took off that environment
(`rolledBackIssues`); they count as not deployed there until a later deployment brings them back. A rollback that
GitHub can't see as `behind` (e.g. trigger commits on a deployment branch without a version file or payload) is not
detected. (`server/lib/deployment-sync.js`.)

### What does "skipped QA" mean?

A successful QA or PROD deployment gets **skipped TEST** / **skipped QA** when the stage before it never had a
successful deployment of the same version: no earlier deployment there with the same tag/ref or the same version
label, and the code (the git tree) differs from that stage's newest deployment, so another commit with identical
files on a deployment branch does not count. It is judged once, when the deployment is synced, because older
deployments of the earlier stage may later be removed by retention. A repository that never deploys to that stage
(no QA at all) never gets it, and neither does a deployment GitHub can't compare. It shows next to the version in the
environment card and in the deployment history. It points out a skipped stage; it does not block anything — the gate
belongs in the deploy workflow (`design-docs/WDROZENIA-W-REPO-APLIKACJI.pl.md`). (`skippedStage()` in
`server/lib/deployment-logic.js`, `server/lib/deployment-sync.js`.)

### How is "manual" versus "automatic" decided?

A deployment's status history usually links to the GitHub Actions run that performed it. ShipScope asks GitHub what
triggered that run: `workflow_dispatch` (the "Run workflow" button) means manual; a push, a schedule and similar
mean automatic. Without such a link the deployment counts as not manual. At most 30 runs are looked up per
repository per sync, so a large backlog cannot use up the rate limit on a badge. Needs the GitHub App's Actions read
permission. (`server/lib/deployment-people.js`.)

### How is deploy duration calculated?

The time between the earliest and the latest status GitHub recorded for the deployment (queued, in progress,
succeeded…). GitHub's `inactive` marker, added later when a newer deployment replaces this one, is ignored. With
only one status there is nothing to measure, so no duration is shown — that does not mean an instant deploy.
(`computeDeployDurationMs`, `server/lib/deployment-logic.js`.)

### Where does the version shown for a deploy come from?

The same rule for every environment. GitHub records a deployment at the commit its workflow ran on, and that is
often not the code that shipped: a PROD deploy started from `main` that ships `v1.0.0` again is recorded at
`main`'s head, which may carry a newer tag and be commits ahead of QA. First match wins:

1. the deployment's **payload**: `version` and/or `sha` (or `commit`) written by the pipeline that created the
   deployment — the only signal that says what really shipped (see [ONBOARDING.md](ONBOARDING.md#versions-from-your-pipeline));
2. a **version file** in the deployed commit, when the repository has one set (Settings → GitHub → the
   repository's pencil button → Version file) — for repos whose QA/PROD deploy commits only contain a line like `version=v1.6.0`;
3. a GitHub **Release** pointing at that exact commit;
4. a plain git **tag** on that commit;
5. a version-like string (`v1.2.3`, `1.2.3`) in the **commit message**;
6. the shortened **commit SHA**. When the commit gets a Release or tag later (a pipeline that tags after it
   deploys), the next sync within 48 hours shows that instead; this does not apply with a version file, whose
   deployed commit is only a trigger.

A payload `sha` GitHub knows is what drift and issue ranges compare; a payload `version` is matched to a tag like
the version file's value (below), and one that matches no tag or commit is shown but not compared.

The version file's (or payload's) value is matched to a tag: as written, then with the `v` prefix added or dropped, then — for a
version with a suffix such as `1.4.25-okta`, `2.0.0-rc.1`, `1.0.0+build5` or `1.0.0_hotfix` — the base tag `1.4.25`
(an exact tag always wins). The version shown stays as written (`1.4.25-okta`); the tag is used for the issues,
rollback and drift. `version=latest` means the newest published (non-pre-)release that existed when the deployment
was created, and that tag is shown. A pipeline that writes the concrete version (`version=v1.1.46`) is still the
better choice: "latest" is a guess.

Releases and tags come before the message because free text can mention an unrelated version; a Release or tag is
a deliberate signal. A deploy straight from a feature-branch commit usually ends at the SHA because no signal
exists. Only a verified Release/tag (or the SHA) is used for GitHub comparisons; a version taken from a message is
shown, not trusted. (`server/lib/version-resolution.js`.)

### What does a service's state on an environment card mean?

Each service on a stage has one state: **Failed** when its newest deployment there failed (the version still
running is shown), **Rolled back** when the running deployment is a rollback ("was …" names the version it
replaced), otherwise by its flags on that stage: **Released** when every flag of the service is on, **Hidden** when
every one is off, **Partial** when some are on or partly rolled out, and **Deployed** when it has no flag ShipScope
knows. The tooltip gives the counts. (`serviceStageState()` in `docs/app-technical-matrix.js`.)

### What does "Drift between stages" list, and when does a service show up there?

The panel below the cards lists each service whose **code** on a stage differs from the stage before it
(`test` → `qa` → `prod`), and the "FE on, BE off" warnings: a frontend shows a change while a backend it needs has
its flag off or lacks the code. **Compare QA → PROD** narrows the list to what PROD lacks of QA. **Show diff** opens
the details; **Open flag** opens the flag in the list below.

How it is decided for each pair of environments:

1. The two deployed commits' **git trees** are compared. The same tree means the same files: no marker, however many
   commits separate them (merges, squashes and deployment branches create new commits for identical code).
2. Otherwise the file lists are compared by path and content. Paths the repository's settings exclude (deployment
   plumbing such as `.github/`, `README.md`, `trigger.properties`; Settings → GitHub → pencil → Paths not counted as drift)
   do not count. No differing file left: no marker.
3. If the comparison cannot be trusted — a GitHub error, or a repository too large for one listing (100,000 entries
   / 7 MB) — the result is **Unknown**, never "no difference".

The window shows the number of differing files (a rename counts as two), the first 20 paths and how many were
ignored; then the **Git history** counts: commits the other environment has that this one lacks, and the opposite
(e.g. a hotfix that skipped the earlier environment). History counts commits, not code, so "786 behind TEST" can
mean zero changed files; they are context only. It does not cover configuration, environment variables, images or
feature flags.

To see whether two environments really run different changes, compare the Jira issues (or the commit range link)
of their current deployments in Deployment history: no overlap means unrelated changes, not the same release at a
different pace. (`server/lib/env-drift.js`, `server/lib/tree-diff.js`.)

### How long are deployments kept, and when does a new one appear?

ShipScope shows the current state; GitHub keeps the full history. Deployments older than the workspace's retention
(Settings → General, 7–730 days, default 90) are removed daily, except — per repository and environment — the
latest deployment and the latest successful one, which are what "current version", drift and rollback need. Whether
an issue ever shipped is remembered separately and survives this cleanup (the `issue_deployments` table), together
with whether a rollback took it off since. New
deployments arrive with the periodic sync (every 15 minutes by default) or about 30 seconds after GitHub reports
them, when webhooks are on. (`server/lib/retention.js`, `server/worker.js`.)

## Feature flags

### Where do flags come from, and how is on/off determined?

Flags kept in a file in the repository are read by ShipScope itself, at the commit each environment last deployed
successfully; each value counts from that deployment's time (ONBOARDING.md, "Feature flags in your code"). For
flags kept elsewhere an admin adds flag sources in Settings; each source sends the full state of its flags (`off` / `on` / `partial` with a rollout percentage) with
its own token to `POST /api/flags/ingest`. A flag the source stops sending disappears; an older message never
overwrites a newer one.

Each flag has two slots per environment: **build** (from sources of kind build) and **runtime** (kind runtime).
When several sources of one kind report the same flag, the higher priority wins. When both slots have a value,
runtime wins on the dashboard and a disagreement is marked (see below). (`server/lib/flags.js`, rules in
`server/lib/flags-logic.js`.)

A source applies to the services (tracked repositories) an admin ticks for it. Each service keeps its own value
of a flag: inside one service runtime beats build, then the higher priority, then the later change; a value from the
backend's source never decides the frontend's. In Settings → GitHub a repository can also be marked as having no
feature flags. (`flagStatesByComponent`, `componentsOrder[].flagCoverage` in the dashboard data.)

### How is the release status of an issue (Released, Deployed (hidden), Partial, Code deployed) decided?

Only from the services the issue's code reached on that environment
(`issueStatusForEnv()` in `docs/app-model.js`; ADR-003):

- **Gate per service.** Each such service with a flag linked to the issue is a gate:
  - all its linked flags on → on;
  - all off → off;
  - anything else → partial, including a rollout below 100%.

  A service with no linked flag is neutral. A flag linked to one of the issue's sub-tasks counts as linked to the
  issue, the same way a sub-task's deployments do; for a change from a repo, its tasks' flags gate the change.
- **Status from the gates.**
  - All gates on → **Released**.
  - All off → **Deployed (hidden)**.
  - A mix → **Partial**. So does a service that has a linked flag but not the issue's code yet.
  - No gate at all → **Code deployed** (no flag to check).
- **"?" after the status.** At least one service the code reached has no flag source and is not marked as having no
  flags. The level stays, but ShipScope cannot be sure, and the tooltip and the open row name that service. Mark it in
  Settings → GitHub (pencil → Feature flags), or tick it on its flag source, and the "?" goes away.
  The "?" also appears when a service's flag values are not confirmed:
  - its source last sent the full state of that environment longer ago than the source's threshold
    ("not confirmed since …"; by default a day for runtime sources, never for build sources);
  - its last message was refused;
  - it has never sent a full state.

  Settings → Flag sources shows each source's state per environment and lets an admin set the threshold.
- **Red outline and ⚠ on the pill ("frontend on, backend off").** A service marked as a frontend (Settings → GitHub,
  pencil → Role) has the issue's flag on, or partly on, while a service marked as a backend has its own flag for the
  same issue off, or not the issue's code yet. Users may see a feature whose backend is not there. The status itself
  does not change; the tooltip and the open row name both services. Services without a role never warn.

### Which Jira issues does a flag belong to?

From four places, merged:

- the keys the sending source attaches;
- keys an admin sets by hand in Settings (never overwritten by a source);
- Jira itself: a custom field or a label prefix chosen in Settings (Jira → Feature flags in Jira);
- deployed commits: a `Flag: payment-retry` line below a commit's subject links the flag to the work items that same
  commit names (`Change: TSK-57`, or a Jira key). It is linked at once, without an admin's answer. A key an admin
  dismissed for the flag stays dismissed.

For flags read from code, ShipScope also suggests links. When a deployment changes a flag in the file (a new value, a
new flag, a flag removed), the commits since the previous reading that touched that file name their Jira keys. Those
keys show as "Suggested" on the flag in Settings → Flags, where an admin links one (it becomes a hand-set link) or
dismisses it (never suggested again for that flag). A suggestion is never a link by itself.

### How is the stale flag note (🧹) calculated?

Only for a flag with at least one linked Jira issue, all of them Done. ShipScope then takes the longest time the
flag has been on in any environment; at 60 days or more it suggests removing the flag. If any linked issue is not
Done, or the flag is off everywhere, nothing is shown. (`flagStaleWarning`, `STALE_FLAG_DAYS`,
`docs/app-technical-flags.js`.)

### How is the "blast radius" warning calculated?

Only for a flag linked to more than one Jira issue: if at least one is Done and at least one is not, turning the
flag on would release unfinished work together with finished work, so a warning is shown. (`flagBlastRadius`.)

### How is "build versus runtime divergence" shown?

Where a flag and environment have both a build value and a runtime value that disagree, the environment's badge in
the flags list gets a dashed outline and its tooltip shows the hidden build value — the one that comes back if the
runtime override is removed. (`renderFlags`, `docs/app-technical-flags.js`.)

### Who changed a flag, and when?

Every value change a source reports is kept in the flag's history (`flag_value_history`), with the sender's own
change time and the name it gives (else the source's name).

### How do I try the flags adapter in another repository?

Start with a dry run: it needs no ShipScope, no token, and shows the exact message the adapter would send.

1. **Let the other repository use the Action.** When this repository is private, open its Settings → Actions →
   General → Access and allow repositories of the same owner. A public one needs nothing.
2. **Dry run.** In the other repository add a flags file, e.g. `config/flags.prod.json` with
   `{ "newCheckout": true, "darkMode": "off", "search": 25 }`, and a workflow you start by hand:

   ```yaml
   # .github/workflows/shipscope-flags.yml
   name: ShipScope flags
   on: workflow_dispatch
   jobs:
     flags:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v7
         - uses: dbqm45/evdt-service-shipscope/adapters/flags@v0.2.17   # or a newer release tag
           with:
             environment: prod
             files: config/flags.prod.json
             dry-run: true
   ```

   Run it from the Actions tab. The log shows the message (`newCheckout` on, `darkMode` off, `search` partial 25) and
   "Dry run: 3 flags for prod, nothing sent."; a value it cannot read fails the step and names the flag and the file.
3. **Send for real.** In ShipScope, Settings → Sources: add a source (kind build) and copy its token. In the
   other repository add the secret `SHIPSCOPE_FLAGS_TOKEN` (the token) and the variable `SHIPSCOPE_URL` (the
   ShipScope address, e.g. the Render one; GitHub's runners cannot reach `localhost`). Replace `dry-run: true` with:

   ```yaml
             shipscope-url: ${{ vars.SHIPSCOPE_URL }}
             token: ${{ secrets.SHIPSCOPE_FLAGS_TOKEN }}
   ```

   The log ends with "ShipScope (<source>): 3 flags for prod, 3 changed, 0 removed, new: …".
4. **Check in ShipScope.** The source shows "received" with the counts, the flags are in Settings → Flags
   and on the dashboard (Environments → Feature flags). Running the workflow again changes nothing (0 changed); removing a
   flag from the file and running it marks that flag removed.
5. **See a refusal.** Set the token to a wrong value: the step fails with 401. Give a flag a value like `"maybe"`:
   the adapter stops before sending. A message ShipScope itself refuses shows under the source as "last message
   refused" with the reason.

Your flags in another layout (one `.ts` file per environment and domain, as in an Nx monorepo): in step 2 use
`files: domains/*/config/flags/{env}.ts` and `env-map: dev=test, qa=qa, prod=prod` instead of `environment` and the
JSON file; the log lists the files it skipped (e.g. `local.ts`). When and how to use the adapter, with every option and error: `ONBOARDING.md`, "When to use the adapter" and "The flags
adapter, step by step".

Against a local server (`npm run dev`), use the command line instead of the Action, from a checkout of this
repository: `SHIPSCOPE_URL=http://localhost:3000 SHIPSCOPE_FLAGS_TOKEN=shpi_... node adapters/flags/shipscope-flags.js
--env prod --file <path to the other repository>/config/flags.prod.json`. Options: `adapters/flags/README.md`;
more examples: `ONBOARDING.md`, "Sending feature flags".

### What does a complete workflow look like?

A file to copy into the other repository (adapter version **v0.2.17**). It sends the flags of every environment after
each merge that changes them, and can be started by hand, by default as a dry run:

```yaml
# .github/workflows/shipscope-flags.yml
name: ShipScope flags

on:
  push:
    branches: [main]
    paths: ['config/flags/**']           # only when the flags change
  workflow_dispatch:                     # by hand, from the Actions tab
    inputs:
      dry-run:
        description: Print the message, send nothing
        type: boolean
        default: true

permissions:
  contents: read

concurrency:
  group: shipscope-flags                 # one run at a time, in order
  cancel-in-progress: false

jobs:
  flags:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v7
      - uses: dbqm45/evdt-service-shipscope/adapters/flags@v0.2.17
        with:
          shipscope-url: ${{ vars.SHIPSCOPE_URL }}
          token: ${{ secrets.SHIPSCOPE_FLAGS_TOKEN }}
          files: config/flags/{env}.json        # config/flags/test.json, qa.json, prod.json, …
          env-map: dev=test, qa=qa, prod=prod   # dev.json is test; other files (local.json) are skipped
          changed-by: ${{ github.actor }}
          dry-run: ${{ github.event_name == 'workflow_dispatch' && inputs.dry-run }}
```

It needs the variable `SHIPSCOPE_URL` and the secret `SHIPSCOPE_FLAGS_TOKEN` (repository Settings → Secrets and
variables → Actions), and, when the ShipScope repository is private, access to its Actions (previous question, step 1).
A push to `main` always sends; a manual run sends only with "dry-run" unticked.

Other layouts change only the `with:` lines:

| Your flags | Instead of `files` / `env-map` |
| --- | --- |
| Nx monorepo, `domains/<domain>/config/flags/{local,dev,test,qa,prod}.ts` | `files: domains/*/config/flags/{env}.ts`, `env-map: dev=test, qa=qa, prod=prod` (and `paths: ['domains/*/config/flags/**']`) |
| One YAML file per environment with a list of flags | `files: config/flags/{env}.yaml`, `path: features`, `rollout-path: rollout` |
| One file for one environment | `environment: prod`, `files: config/flags.prod.json` (no `env-map`) |
| Flags switched live at a URL | `environment: prod`, `url: https://…/flags`; trigger `schedule: [{ cron: '*/15 * * * *' }]` instead of `push` |

To send with each deploy instead, put only the adapter step at the end of the deploy job, with `environment:` and that
environment's file. Pin the version (`@v0.2.17`); a newer ShipScope release is picked up by changing the tag.

A tag can still be moved on GitHub (the release tags here are not protected, `design-docs/SECURITY.md`). To be sure
the step runs exactly the code you reviewed, pin the commit of the release instead, with the version in a comment so
that Dependabot and readers know which one it is:

```yaml
      - uses: dbqm45/evdt-service-shipscope/adapters/flags@7af9d4a499362694e5f194bc56ef5fb0451ecebc # v0.2.17
```

The commit of any release: `git ls-remote https://github.com/dbqm45/evdt-service-shipscope 'refs/tags/v0.2.17^{}'`
(the tag is annotated: without `^{}` you get the tag object, not the commit).

## Jira

### Which issues does ShipScope show?

An admin picks boards in Settings. Each sync re-reads every board's current increment (PI, sprint, release or month,
depending on the board's rhythm) in full, plus the Epics of its issues; a board's first sync also takes the
previous increment. An issue's sprint is the one on the board being synced. Older increments stay as they were last
seen. Changes appear with the next sync (every 15 minutes by default) or about 30 seconds after a Jira webhook.
(`server/lib/jira-sync.js`, rules in `server/lib/jira-model.js`.)

### Can work items come from a repo instead of Jira?

Yes. A tracked repository may keep its changes in `docs/project/changes/<CHG>/` (the pdi contract's layout, written by
tf):

- `intent.md` gives the change's title (its first `# ` heading);
- `plan.md` lists its tasks in the YAML header (`tasks: [TSK-57, TSK-58]`), with each task's title and status
  (`planned`, `in_progress`, `in_review`, `done`; `dropped` ones are left out) on the first body line that names it.

They show as the increment "Changes (repo)": a change is a group header like an Epic, its tasks the rows under it.
A commit naming a task (`Change: TSK-57`) counts for the task and for its change, so the change's status follows
its tasks' deployments.

The folder is read on the default branch after each repository sync, only when a commit touched it. A file that
cannot be read shows as "changes folder: N problems" in Settings → GitHub; the other changes still count. Keys link
to the file on GitHub. (`server/lib/work-items.js`, rules in `server/lib/work-items-model.js`.)

### How is "sprint" different from "PI"?

A PI (Program Increment) usually spans several sprints. Both come from the Jira Sprint field: `pi` is derived from
the sprint name (`27.3.1` → `PI-27.3`, or the board's own PI-name template), `sprint` is the name itself. For boards
that don't work in PIs the "increment" is the sprint, the release or the month, and the selector shows that instead.
(`server/lib/jira-model.js`.)

### How is an issue linked to a deployment, and why can it say "Not deployed"?

Through the Jira keys in the deployment's commit messages: the commits between the previous successful deployment on
that environment and this one, or, for the first deployment there, the newest 100 commits up to the deployed one (its
head is often a merge commit without keys). An issue counts as deployed on an environment when a
successful deployment there names its key or the key of one of its sub-tasks, and no later rollback there took that
key off again (see "How is rollback decided?"). An issue with no deployment of its own
and no flag also counts as deployed where **every** issue it "is blocked by" is deployed (each blocker matched on its
key and its sub-tasks' keys): a bug fixed in a Story's sub-task shows the Story's deployments. Only one level of
blockers is followed. "Not deployed" means none of this matched; issues synced before the sub-task and blocker keys
were added match on their own key until the next Jira sync. (`issueKeys()`, `deployedViaBlockers()` in
`docs/app-model.js`; `subtaskKeys`/`blockedByKeys` from `server/lib/jira-model.js`.)

## Release plan

### What does it show?

Plan against reality, per Epic (lines from Jira) or per change (a plan from a repo, later):

- **Lines R1…Rn.** R1 is the MVP. Each issue is in the line its Jira label names (`release:R1` by default; Settings →
  Jira → Release lines can use a fixVersion or a field instead). Every item shows its PROD status pill, computed like
  everywhere else (`issueStatusForEnv()`). A line reads "R1 released" once every item in it is with users on PROD
  (Released, or Code deployed with no flag to wait for).
- **Flags.** The flags linked to the items, with how far each is out on PROD: on = 100%, a partial rollout its
  percentage, off = 0. Across services the widest exposure counts.
  - With a plan (a change's `release.yaml`), the flag's stage is the last planned stage it reached: a % stage once
    the rollout is at least that, a named stage such as "internal" once the flag is on for anyone. Days in the stage
    count from the flag's last change on PROD, against the stage's `min_days`: "3 of 7 days" while waiting, "Ready
    for 100%" after that. A flag past its `remove_by` date is outlined in red, with the days since.
  - Without a plan (Jira mode) only the rollout shows, marked "No plan".
- **Plans from a repo.** A change's `docs/project/changes/<CHG>/release.yaml` (the pdi contract's release plan) is read
  with its work items and checked against the contract's schema. A file that breaks it shows as a problem of the
  changes folder in Settings → GitHub, and that plan is not shown, rather than an empty one. A plan that is valid but
  inconsistent (its MVP line missing, a task in two lines, a flag task in no line) is shown with those problems
  above its lines; tf checks this when the plan is written.

Lines are read from every synced issue, not one PI, so the PI selector is hidden on this tab.

The same model sends events, when an admin subscribes an address in Settings → General ("Outgoing events"):
`release.stage_changed` when a planned flag moves to another stage on PROD, and `feature.released` with `release`
when a line becomes released (R1 = the MVP is with users). The first look only records the current state, so
nothing from before the subscription is sent.
(`releasePlanModel()`, `flagPlanStatus()` in `docs/app-model.js`; `docs/app-release-plan.js`.)

## Delivery summary

### What does it show?

Issues that are live for users on PROD — `released` (deployed and its flag on) or deployed with no flag to wait for.
On the left, the sprints of each increment (newest first), each with the day it last shipped something to PROD and
its item and bug-fix counts; on the right, the sprint you click (the newest by default): four figures — items on
PROD, released to users (flag on), code deployed with no flag, bugs fixed — then "Features & improvements" and "Bug
fixes". Each item shows its type, Jira key, PROD status pill and the date it first reached PROD. Unreleased issues
are not listed. The Service and Type filters narrow the list; "Copy as Markdown" copies the selected sprint as a
ready release note. (`docs/app-release-notes.js`, `issueIsReleasedToProd`, `earliestProdDeployedAt`.)

### Why is it empty although Jira is connected?

Nothing has reached PROD yet in the selected increment, or no deployment's commit messages mention the issues' keys
or their sub-tasks' keys (that is how an issue is linked to a deployment; a commit naming only a sub-task counts for
its Story). Check the Jira connection and board sync time in Settings.

## Data freshness

### What does "synced HH:MM" in the header mean?

The most recent successful deployment sync of any of the workspace's repositories. A repository whose sync fails
shows its error in Settings → GitHub.

## Credentials

No secrets live in app repositories. The workspace connects the ShipScope GitHub App (installed by the organization,
chosen repositories only, read access) and Jira (Atlassian sign-in; ShipScope stores only an encrypted refresh
token). Flag sources use their own tokens, created and revoked in Settings.
