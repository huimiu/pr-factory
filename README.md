# PR Factory

Automated PR implementation and review factory with live step status and a human approval gate.

This system never merges a pull request.

## Run locally

Use Node.js 24 LTS. The demo does not need any tokens.

```bash
npm ci
HOST=127.0.0.1 npm start
```

`npm start` builds the React page, then serves it with the API on [http://localhost:3000](http://localhost:3000). Click **Start demo run**, or:

```bash
npm run demo
```

The demo flow stays on this machine. It does not clone or change other repositories.

Optional environment variables:

- `PORT` (default `3000`)
- `HOST` (default `0.0.0.0`)
- `DEMO_STEP_MS` (default `1500`) — delay for each demo step
- `DATA_DIR` (default `./data`)
- `PUBLIC_BASE_URL` — externally reachable HTTPS URL used for run links
- `WATCHED_REPOS` — optional comma-separated `owner/name` seed. The page can add repositories and pull requests even when this is empty.
- `GITHUB_WEBHOOK_SECRET` — shared secret used to verify `X-Hub-Signature-256`
- `GITHUB_TOKEN` — token used to read pull requests, push comment fixes, and resolve review threads
- `COPILOT_GITHUB_TOKEN` — Copilot SDK token. Falls back to `GH_TOKEN`, then `GITHUB_TOKEN`
- `COMMENT_LOOP_MAX_ROUNDS` (default `3`)
- `COPILOT_MODEL` (default `gpt-6.2-sol`) — initial model for both Copilot nodes. `auto` is rejected.
- `COPILOT_REASONING_EFFORT` (default `max`) — initial reasoning effort for both nodes
- `GITHUB_POLL_MS` (default `0`) — optional comment reconciliation interval
- `GITHUB_BOT_LOGIN` — ignore comments from this login
- `PR_FACTORY_GITHUB=fake` / `PR_FACTORY_COPILOT=fake` — local fakes for verification without live GitHub or Copilot

## Workflow settings

Open **Workflow settings** (`/settings`) from the dashboard. Saved settings are shared across the factory, persist under `DATA_DIR`, and apply without a restart.

- **Implementation** controls the demo implementation step and live comment fixes. When it is off, in-scope comments wait for a person instead of changing code, pushing a commit, or resolving a thread.
- **Code review** controls the simulated review step in demo runs. It does not add an automated GitHub code review.
- **Watch PR comments** pauses comment intake, polling, and new comment rounds. PR lifecycle events and failed checks still run. Queued comments resume when monitoring is enabled again; optional polling can also pick up missed comments.

The comment scope check and implementation can use different Copilot models and reasoning efforts. **Load available models** uses the configured Copilot account, or you can enter an explicit model ID. **Model default** omits the reasoning override; it does not enable Auto model selection. The environment defaults apply until the settings are first saved.

Demo runs keep their original step selection. A comment round already in progress keeps the settings it started with. Human approval remains required to finish a demo, and the factory never merges PRs.

## How the steps work

Each demo run follows an explicit state machine:

1. `pickup` → `implement`
2. `implement` → `review`
3. `review` → `awaiting_approval`
4. `awaiting_approval` → `finish` after a human approves
5. `awaiting_approval` → `rejected` after a human rejects

The run skips `implement` or `review` only if the respective step was disabled when it started. The orchestrator cannot skip the human gate.

Each run records:

- current step
- timestamps for every step entry and exit
- whether it is blocked on a human
- the decision needed while blocked

The page shows each run as a flowchart and updates live over server-sent events (`GET /api/stream`). Completed, current, waiting, and rejected steps are marked separately. **View timestamps** opens the recorded step history.

The page is a Vite + React app in a dark theme. UI controls use shadcn/ui. The flowchart uses React Flow (`@xyflow/react`).

Step work is done by pluggable runners (`pickup`, `implement`, `review`, `finish`). The built-in demo runners simulate that work locally so the full flow can be verified without touching other repositories.

## How approval works

After the last enabled step, the demo run enters `awaiting_approval` and stops. It stays there until a person decides.

- Page: **Approve** or **Reject** on a blocked run
- API: `POST /api/runs/:id/approve` or `POST /api/runs/:id/reject`

Approval is idempotent: a second approve returns the original decision and timestamp. The run continues to `finish` only after approval. Finish records completion. It does not merge.

## Human-needed signal

An outside watcher can poll:

- `GET /api/blocked` — runs currently waiting on a human, including PR, step, decision needed, and link
- `GET /api/events?type=blocked_on_human` — persisted event log
- `data/events.jsonl` — the same events on disk

This factory does not send Slack, email, or any other external notification.

## Watching GitHub pull requests

`POST /api/webhooks/github` receives GitHub deliveries. The factory verifies `X-Hub-Signature-256` with HMAC-SHA256 and a constant-time compare, then records the delivery id so a repeated `X-GitHub-Delivery` cannot start the comment loop twice.

Watched events:

- `pull_request` — open, update, or close a watch run
- `pull_request_review_comment` and pull-request `issue_comment` — enqueue a comment
- `check_run` and `workflow_run` — record a failed GitHub Actions check and stop at the human gate
- `ping` — acknowledge webhook setup

A webhook is the primary intake because GitHub pushes comment and check events as they happen. Optional polling (`GITHUB_POLL_MS`) re-lists open pull request review comments for watched repositories. Use it only as reconciliation after a restart or a missed delivery; the webhook remains the live path.

Watch targets are added from the page by pasting a pull request URL (`https://github.com/owner/repo/pull/123`), a repository URL (`https://github.com/owner/repo`), or `owner/repo`. They are stored under `DATA_DIR` and survive a restart. A pull request URL watches that pull request. A repository URL watches that repository's pull requests. Events for anything that was not added do not start a comment loop. `WATCHED_REPOS` is only an optional seed.

## Comment loop

When a new comment arrives on a watched pull request, the factory:

1. Records the event on the run, including the comment, timestamp, and current step
2. Asks the Copilot SDK whether the comment is reasonable and in scope
3. If it is in scope and implementation is enabled, checks out the pull request branch, asks Copilot to change the code, pushes the commit to that branch, and marks the review thread resolved
4. Repeats until there are no pending comments, a comment needs a person, or `COMMENT_LOOP_MAX_ROUNDS` is reached

Out-of-scope, unreasonable, or ambiguous comments stop at the human gate. The factory does not change code for those comments. A failed check also stops at the human gate. Approving a watch run acknowledges the gate and resumes watching. Rejecting stops that watch run. The factory never merges a pull request.

The Copilot SDK integration uses `@microsoft/copilot-sdk` (`CopilotClient`, `createSession`, `sendAndWait`). Each session uses the model and reasoning settings for its node. There is no silent fallback to Auto.

Each run records every received event and every loop round: current step, timestamps, the comment or check, the in-scope decision, and whether the run is blocked on a human. The flowchart page shows those records live over `GET /api/stream`.

## Deploy to Azure App Service

[The deploy workflow](.github/workflows/deploy.yml) runs on pushes to `main`, including pull request merges. It installs the lockfile, runs the build and tests, and deploys a ZIP of the built UI, server, and production dependencies. Failed builds do not deploy. Once set up, the workflow can also be run manually from `main`.

If you connect the app to GitHub in Azure's Deployment Center, use this workflow rather than generating a second one.

One-time setup:

1. Use the existing `pr-factory` Linux App Service with Node.js 24 LTS, startup command `node server.js`, and `SCM_DO_BUILD_DURING_DEPLOYMENT=false`. Keep one instance: the store only coordinates writes within one process. Keep `DATA_DIR=/home/data/pr-factory` outside the deployment directory so runs, watch targets, and workflow settings survive deployments. Set `PUBLIC_BASE_URL` to the site's HTTPS URL.
2. In App Service **Authentication**, upgrade to Auth V2 if needed, configure a sign-in provider (for example, Microsoft Entra ID restricted to assigned operators), and require authentication. Then use the Azure CLI `authV2` extension and run `az webapp auth update -g <resource-group> -n pr-factory --excluded-paths /api/webhooks/github`. The dashboard, workflow settings, and their APIs have no in-app login. The workflow checks both the Azure settings and whether the live API blocks anonymous requests.
3. Create a GitHub environment named `production` and allow deployments only from `main`. Require pull requests for `main` and do not let the runtime GitHub token bypass the rule. Otherwise, direct pushes to `main` also deploy.
4. Set up [Azure OIDC for GitHub Actions](https://learn.microsoft.com/en-us/azure/app-service/deploy-github-actions) with a Microsoft Entra application or user-assigned managed identity. Use issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`, and subject `repo:huimiu@107838226/pr-factory@1508302125:environment:production`. The subject includes the owner and repository IDs because this repository uses [immutable GitHub OIDC subjects](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims). Grant that identity **Website Contributor** scoped to the App Service, not the subscription.
5. In the `production` environment, set the variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, and `AZURE_WEBAPP_NAME` (`pr-factory`). Deployment does not use a publish profile or the application's runtime tokens.

## Secrets

Secrets are read only from the process environment. On Azure App Service that means application settings, optionally backed by Key Vault references. Do not put tokens in the repository, the page, or checked-in config.

- Store `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, and `COPILOT_GITHUB_TOKEN` as App Service application settings
- Prefer a Key Vault reference such as `@Microsoft.KeyVault(SecretUri=https://<vault>.vault.azure.net/secrets/github-token/)` when the host is already wired to Key Vault
- The process never logs secret values, never returns them from `/api/*`, and redacts them from recorded events, comments, and error messages
- Webhook requests with a missing or invalid signature are rejected before any run is created

Operator setup before the deployed site can watch real pull requests:

1. Set the application settings above. Give `GITHUB_TOKEN` access only to the repositories it needs, with **Contents** and **Pull requests** read/write permissions. Give `COPILOT_GITHUB_TOKEN` access to Copilot and the configured model (`gpt-6.2-sol` by default). Git must be available on the host; the SDK ships its Copilot CLI.
2. In each watched repository, add a webhook at `https://<app-host>/api/webhooks/github` with content type `application/json` and the same secret as `GITHUB_WEBHOOK_SECRET`. Subscribe to pull requests, pull request review comments, issue comments, check runs, and workflow runs. Check that GitHub's ping delivery succeeds.
3. Add the repository or PR in the signed-in dashboard, or seed repositories using `WATCHED_REPOS`. Only enable the write-enabled loop where PR comments come from trusted contributors: a signed delivery authenticates GitHub, not the commenter, and an accepted comment can cause the agent to push code. The current Git client expects the PR branch to live in the watched repository, not in a fork.

## Tests

```bash
npm test
```
